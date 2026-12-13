import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * zx_20261205_1「续」：自动更新的可续传下载核心。
 *
 * 病根：electron-updater 的错误路径会主动删临时文件并清空 pending（AppUpdater.js `removeFileIfAny`），
 * 下一次下载必从 0 字节开始。本模块在它的唯一下载口（`httpExecutor.download`）外包一层：
 * `.part` + `.meta.json` 落盘、HTTP Range 续传、断流重试；下完先本地校 sha512，再交给更新器。
 *
 * 本文件**不 import electron**（rr 可直接试）；网络适配器由调用方注入。
 */

export interface HttpResponseLike {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data', cb: (chunk: Buffer) => void): void;
  on(event: 'end', cb: () => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  /** 可选：有背压时暂停/恢复。Electron 的 IncomingMessage 与 node:http 均提供。 */
  pause?(): void;
  resume?(): void;
}

export interface HttpRequestHandle {
  abort(): void;
  on(event: 'response', cb: (res: HttpResponseLike) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
}

export interface HttpAdapter {
  /** 每次调用都从**原始 URL** 发起；适配器内部跟 302（签名地址不落盘、每次重试重新取）。 */
  request(opts: { url: string; headers: Record<string, string>; method?: 'GET' }): HttpRequestHandle;
}

export interface ResumableProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface ResumableDownloadOptions {
  url: string;
  destination: string;
  partDir: string;
  sha512?: string;
  headers?: Record<string, string>;
  onProgress?: (p: ResumableProgress) => void;
  cancellationToken?: { cancellationRequested?: boolean; cancelled?: boolean };
  adapter: HttpAdapter;
  /** 缺省 6 次（含首次）。 */
  maxAttempts?: number;
  /** 每次重试前的等待；缺省 [2000, 5000, 10000, 20000, 30000]。 */
  retryDelaysMs?: number[];
  /** 无新字节多久判定本次尝试失败；缺省 30s。 */
  idleTimeoutMs?: number;
  onLog?: (line: string) => void;
  now?: () => number;
}

export type ResumeAction = 'append' | 'restart' | 'verify' | 'fail';

/** `bytes 0-99/1000`、`bytes * /1000`（416）；未知总量为 null。 */
export function parseContentRange(
  header: string | null | undefined,
): { start: number; end: number; total: number | null } | null {
  if (!header) return null;
  const m = /^\s*bytes\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)\s*$/i.exec(header);
  if (!m) return null;
  const total = m[3] === '*' ? null : Number(m[3]);
  if (m[1] === undefined) return { start: -1, end: -1, total };
  return { start: Number(m[1]), end: Number(m[2]), total };
}

/** 残件键：有 sha512 按其定键（同包跨会话稳定），否则按 URL。只产出 16 位 hex。 */
export function updatePartKey(input: { sha512?: string; url: string }): string {
  const basis = input.sha512 ? `sha512:${input.sha512}` : `url:${input.url}`;
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

/** 408/429/5xx 可重试；其它 4xx 立即失败（404 资产缺失不空转）。 */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** 与 builder-util-runtime 的判别一致：128 位纯 hex 视为 hex，否则 base64。 */
export function normalizeSha512(expected: string): { value: string; encoding: 'hex' | 'base64' } {
  return { value: expected, encoding: /^[a-f0-9]{128}$/i.test(expected) ? 'hex' : 'base64' };
}

/**
 * 续传决策：
 * - 200 且无残件 ⇒ append；200 且有残件 ⇒ restart（服务器忽略了 Range，绝不能追加）
 * - 206 且起点与残件大小吻合 ⇒ append；否则 restart
 * - 416 且残件已等于总量 ⇒ verify；否则 restart
 * - 其它非重试状态 ⇒ fail（可重试状态由调用方先分流）
 */
export function decideResume(input: {
  status: number;
  existingSize: number;
  contentRange: { start: number; end: number; total: number | null } | null;
}): ResumeAction {
  const { status, existingSize, contentRange } = input;
  if (status === 200) return existingSize === 0 ? 'append' : 'restart';
  if (status === 206) {
    return contentRange && contentRange.start === existingSize ? 'append' : 'restart';
  }
  if (status === 416) {
    return contentRange?.total != null && existingSize === contentRange.total ? 'verify' : 'restart';
  }
  if (status >= 400 && !isRetryableStatus(status)) return 'fail';
  return 'fail';
}

export interface PartMeta {
  url: string;
  total: number | null;
  etag?: string | null;
  lastModified?: string | null;
}

/**
 * 残件清理：
 * - 给了 `keepKey`：删除所有**其它键**的 `.part` / `.meta.json`（新版本取代旧版本）；
 * - 未给 `keepKey`：只删除 mtime 早于 `now - maxAgeMs` 的件。
 * 返回删除的文件数。
 */
export async function cleanupUpdateParts(
  partDir: string,
  opts: { keepKey?: string; maxAgeMs: number; now?: number },
): Promise<number> {
  const now = opts.now ?? Date.now();
  let names: string[];
  try {
    names = await fs.promises.readdir(partDir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const m = /^([0-9a-f]{16})\.(part|meta\.json)$/.exec(name);
    if (!m) continue;
    const key = m[1];
    if (opts.keepKey !== undefined) {
      if (key === opts.keepKey) continue;
    } else {
      const p = path.join(partDir, name);
      try {
        const st = await fs.promises.stat(p);
        if (now - st.mtimeMs < opts.maxAgeMs) continue;
      } catch {
        continue;
      }
    }
    try {
      await fs.promises.unlink(path.join(partDir, name));
      removed++;
    } catch {
      /* 已被别的路径清掉：不影响本次下载 */
    }
  }
  return removed;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

class RetryableError extends Error {
  readonly code = 'WA_RETRYABLE';
}
class FatalError extends Error {
  readonly code = 'WA_FATAL';
}
class CancelledError extends Error {
  readonly code = 'WA_CANCELLED';
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));
/** builder-util-runtime 用 `cancelled`；本地测试桩可用 `cancellationRequested`。 */
const isCancelled = (t?: { cancellationRequested?: boolean; cancelled?: boolean }): boolean =>
  t?.cancellationRequested === true || t?.cancelled === true;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const headerValue = (
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined => {
  const v = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
  return Array.isArray(v) ? v[0] : v;
};
const fileSize = async (p: string): Promise<number> => {
  try {
    return (await fs.promises.stat(p)).size;
  } catch {
    return 0;
  }
};
const removeIfAny = async (p: string): Promise<void> => {
  try {
    await fs.promises.unlink(p);
  } catch {
    /* 不存在即可 */
  }
};
const formatBytes = (n: number): string => {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
};

async function readMeta(file: string): Promise<PartMeta | null> {
  try {
    const raw = JSON.parse(await fs.promises.readFile(file, 'utf-8')) as Partial<PartMeta>;
    if (typeof raw?.url !== 'string') return null;
    return {
      url: raw.url,
      total: typeof raw.total === 'number' ? raw.total : null,
      etag: typeof raw.etag === 'string' ? raw.etag : null,
      lastModified: typeof raw.lastModified === 'string' ? raw.lastModified : null,
    };
  } catch {
    return null;
  }
}

async function writeMeta(file: string, meta: PartMeta): Promise<void> {
  const tmp = `${file}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(meta));
  await fs.promises.rename(tmp, file);
}

async function hashFile(file: string, encoding: 'hex' | 'base64'): Promise<string> {
  return await new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    hash.setEncoding(encoding);
    fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
      .on('error', reject)
      .on('end', () => {
        hash.end();
        resolve(hash.read() as string);
      })
      .pipe(hash, { end: false });
  });
}

interface AttemptArgs {
  url: string;
  partPath: string;
  metaPath: string;
  existing: number;
  meta: PartMeta | null;
  sha512?: string;
  headers: Record<string, string>;
  onProgress?: (p: ResumableProgress) => void;
  cancellationToken?: { cancellationRequested?: boolean; cancelled?: boolean };
  adapter: HttpAdapter;
  idleTimeoutMs: number;
  now: () => number;
}

/** 单次尝试：发请求、按续传决策写盘；resolve 表示字节流正常结束（或 416 已满）。 */
async function runAttempt(args: AttemptArgs): Promise<{ total: number | null }> {
  const headers: Record<string, string> = {
    ...args.headers,
    'Accept-Encoding': 'identity',
  };
  if (args.existing > 0) headers.Range = `bytes=${args.existing}-`;

  const req = args.adapter.request({ url: args.url, headers, method: 'GET' });

  return await new Promise<{ total: number | null }>((resolve, reject) => {
    let settled = false;
    let idle: ReturnType<typeof setTimeout> | null = null;

    const clearIdle = (): void => {
      if (idle) clearTimeout(idle);
      idle = null;
    };
    const settle = (err?: Error, value?: { total: number | null }): void => {
      if (settled) return;
      settled = true;
      clearIdle();
      if (err) reject(err);
      else resolve(value ?? { total: null });
    };
    const fail = (e: Error): void => {
      try {
        req.abort();
      } catch {
        /* 已结束 */
      }
      settle(e);
    };
    const resetIdle = (): void => {
      clearIdle();
      idle = setTimeout(() => fail(new RetryableError('网络空闲超时')), args.idleTimeoutMs);
      idle.unref?.();
    };

    req.on('error', (e) => fail(asError(e)));
    req.on('response', (res) => {
      void (async () => {
        resetIdle();
        const status = res.statusCode;
        if (isCancelled(args.cancellationToken)) {
          fail(new CancelledError('已取消'));
          return;
        }
        if (isRetryableStatus(status)) {
          fail(new RetryableError(`HTTP ${status}`));
          return;
        }
        const contentRange = parseContentRange(headerValue(res.headers, 'content-range'));
        const action = decideResume({ status, existingSize: args.existing, contentRange });
        if (action === 'fail') {
          fail(new FatalError(`HTTP ${status}`));
          return;
        }

        const contentLength = Number(headerValue(res.headers, 'content-length'));
        const total =
          contentRange?.total != null
            ? contentRange.total
            : status === 200 && Number.isFinite(contentLength)
              ? contentLength
              : (args.meta?.total ?? null);

        if (action === 'verify') {
          settle(undefined, { total });
          return;
        }

        // 记下总量/校验标签，供下次会话续传。
        if (total != null) {
          const meta: PartMeta = {
            url: args.url,
            total,
            etag: headerValue(res.headers, 'etag') ?? null,
            lastModified: headerValue(res.headers, 'last-modified') ?? null,
          };
          try {
            await writeMeta(args.metaPath, meta);
          } catch {
            /* 元数据写失败只影响下次续传，不影响本次 */
          }
        }

        const restart = action === 'restart';
        const out = fs.createWriteStream(args.partPath, { flags: restart ? 'w' : 'a' });
        let transferred = restart ? 0 : args.existing;
        let lastEmit = 0;
        let lastBytes = transferred;
        let lastTime = args.now();

        const emitProgress = (force: boolean): void => {
          const t = args.now();
          if (!force && t - lastEmit < 250) return;
          lastEmit = t;
          const totalNum = total ?? 0;
          const dt = (t - lastTime) / 1000;
          const bps = dt > 0 ? Math.max(0, (transferred - lastBytes) / dt) : 0;
          lastBytes = transferred;
          lastTime = t;
          try {
            args.onProgress?.({
              percent: totalNum > 0 ? Math.min(100, (transferred / totalNum) * 100) : 0,
              transferred,
              total: totalNum,
              bytesPerSecond: bps,
            });
          } catch {
            /* 进度回调是旁路，不打断下载 */
          }
        };
        emitProgress(true);

        let finished = false;
        const finishBody = (err?: Error): void => {
          if (finished) return;
          finished = true;
          try {
            out.destroy();
          } catch {
            /* 已关闭 */
          }
          if (err) {
            fail(err);
            return;
          }
          emitProgress(true);
          settle(undefined, { total });
        };
        out.on('error', (e) => finishBody(asError(e)));
        res.on('data', (chunk: Buffer) => {
          if (finished) return;
          if (isCancelled(args.cancellationToken)) {
            finishBody(new CancelledError('已取消'));
            return;
          }
          resetIdle();
          transferred += chunk.length;
          emitProgress(false);
          // 写盘慢于网络时暂停响应，避免整包进内存。
          if (!out.write(chunk)) {
            res.pause?.();
            out.once('drain', () => res.resume?.());
          }
        });
        res.on('end', () => {
          if (finished) return;
          out.end(() => finishBody());
        });
        res.on('error', (e) => finishBody(asError(e)));
      })();
    });
  });
}

/**
 * 可续传下载：先把字节落到 `<partDir>/<key>.part`，成功校验后再复制到 `destination`。
 * 失败时 `.part` 原地保留（下次调用从断点继续）；成功时也保留到启动清理（安装阶段再失败可秒续）。
 */
export async function resumableDownload(opts: ResumableDownloadOptions): Promise<{
  bytes: number;
  total: number;
  resumedFrom: number;
  attempts: number;
}> {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 6);
  const delays = opts.retryDelaysMs ?? [2000, 5000, 10000, 20000, 30000];
  const idleTimeoutMs = opts.idleTimeoutMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const log = (m: string): void => opts.onLog?.(m);

  const key = updatePartKey({ sha512: opts.sha512, url: opts.url });
  const partPath = path.join(opts.partDir, `${key}.part`);
  const metaPath = path.join(opts.partDir, `${key}.meta.json`);

  await fs.promises.mkdir(opts.partDir, { recursive: true });
  await cleanupUpdateParts(opts.partDir, { keepKey: key, maxAgeMs: 0 });

  let meta = await readMeta(metaPath);
  if (meta && meta.url !== opts.url) {
    meta = null;
    await removeIfAny(partPath);
    await removeIfAny(metaPath);
  }
  // 无元数据的残件不拿来历不明的字节去续。
  if (!meta && (await fileSize(partPath)) > 0) await removeIfAny(partPath);

  let resumedFrom = await fileSize(partPath);
  if (meta?.total != null && resumedFrom > meta.total) {
    await removeIfAny(partPath);
    await removeIfAny(metaPath);
    meta = null;
    resumedFrom = 0;
  }

  let lastError: Error | null = null;
  let attempts = 0;
  let total = meta?.total ?? 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attempts = attempt;
    if (isCancelled(opts.cancellationToken)) {
      throw new CancelledError('已取消');
    }
    const existing = await fileSize(partPath);
    if (existing > 0) resumedFrom = existing;

    try {
      const r = await runAttempt({
        url: opts.url,
        partPath,
        metaPath,
        existing,
        meta,
        sha512: opts.sha512,
        headers: opts.headers ?? {},
        onProgress: opts.onProgress,
        cancellationToken: opts.cancellationToken,
        adapter: opts.adapter,
        idleTimeoutMs,
        now,
      });
      total = r.total ?? total;

      const size = await fileSize(partPath);
      if (r.total != null && size !== r.total) {
        throw new RetryableError(`下载不完整（${formatBytes(size)} / ${formatBytes(r.total)}）`);
      }

      if (opts.sha512) {
        const expected = normalizeSha512(opts.sha512);
        const actual = await hashFile(partPath, expected.encoding);
        if (actual.toLowerCase() !== expected.value.toLowerCase()) {
          await removeIfAny(partPath);
          await removeIfAny(metaPath);
          meta = null;
          throw new RetryableError('sha512 校验未通过');
        }
      }

      try {
        await fs.promises.copyFile(partPath, opts.destination);
      } catch (e) {
        throw new FatalError(`写入更新文件失败：${asError(e).message}`);
      }

      log(`已下载 ${formatBytes(size)} 并校验通过（第 ${attempt} 次尝试）`);
      return { bytes: size, total: r.total ?? size, resumedFrom, attempts };
    } catch (e) {
      const err = asError(e);
      if (err instanceof CancelledError) throw err;
      if (err instanceof FatalError) throw new Error(`下载失败：${err.message}`);
      lastError = err;
      log(`第 ${attempt} 次下载中断：${err.message}`);
      if (attempt >= maxAttempts) break;
      await sleep(delays[Math.min(attempt - 1, delays.length - 1)] ?? 2000);
    }
  }

  const kept = await fileSize(partPath);
  const pct = total > 0 ? Math.floor((kept / total) * 100) : null;
  const suffix =
    kept > 0
      ? `（已保存 ${pct != null && pct > 0 ? `${pct}%` : formatBytes(kept)}，下次检查更新可从断点继续）`
      : '';
  throw new Error(`下载中断：${lastError?.message ?? '未知错误'}${suffix}`);
}

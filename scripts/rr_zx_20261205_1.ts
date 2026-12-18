/**
 * zx_20261205_1「续」自动更新断点续传守门。
 *
 * T1 纯函数：Content-Range 解析、part 键、重试状态、sha512 归一化、续传决策、残件清理。
 * T2（后续追加）：`resumableDownload` 本地 HTTP 端到端（断流续传/忽略 Range/416/404/sha 不符/302/超时/复制失败/取消）。
 * T3/T4（后续追加）：Electron net 适配器与 auto-updater 接线静态判据。
 *
 * 判据读去注释后的代码；断言文案不含失败字形（全量 rr 汇总器按字形计数）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';
import {
  parseContentRange,
  updatePartKey,
  isRetryableStatus,
  normalizeSha512,
  decideResume,
  cleanupUpdateParts,
  resumableDownload,
  type HttpAdapter,
  type HttpResponseLike,
} from '../apps/worker-ant-desktop/src/main/core/resumable-download.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ok ${label}`);
  } else {
    fail++;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const readCode = (p: string): string =>
  stripKeepingLines(fs.readFileSync(path.join(root, p), 'utf-8')).join('\n');

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ── 本地 HTTP 标本：真实 socket + Range + 302 + 断流/挂起 ────────────────────

interface ServedState {
  payload: Buffer;
  ignoreRange?: boolean;
  interruptOnce?: boolean;
  stallOnce?: boolean;
  redirect?: boolean;
  notFound?: boolean;
  interrupted?: boolean;
  stalled?: boolean;
  requests: { url: string; range?: string }[];
}

const makePayload = (size: number): Buffer => {
  const b = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + 7) & 0xff;
  return b;
};

async function withServer<T>(state: ServedState, fn: (base: string) => Promise<T>): Promise<T> {
  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    const url = req.url ?? '/';
    state.requests.push({
      url,
      range: typeof req.headers.range === 'string' ? req.headers.range : undefined,
    });
    if (state.notFound) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (state.redirect && url.startsWith('/asset')) {
      res.writeHead(302, { Location: '/real' });
      res.end();
      return;
    }
    const payload = state.payload;
    const range = typeof req.headers.range === 'string' ? req.headers.range : '';
    const m = /^bytes=(\d+)-$/.exec(range);
    const partial = !state.ignoreRange && m != null;
    const start = partial ? Number(m![1]) : 0;
    if (partial && start >= payload.length) {
      res.writeHead(416, { 'Content-Range': `bytes */${payload.length}` });
      res.end();
      return;
    }
    res.writeHead(partial ? 206 : 200, {
      'Accept-Ranges': 'bytes',
      ...(partial
        ? {
            'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
            'Content-Length': payload.length - start,
          }
        : { 'Content-Length': payload.length }),
    });
    if (state.interruptOnce && !state.interrupted) {
      state.interrupted = true;
      // 确定性断流：固定 256 KiB，等 write 回调确认已刷出后再断开，避免负载下字节数抖动。
      const cut = payload.subarray(start, Math.min(payload.length, start + 256 * 1024));
      res.write(cut, () => setImmediate(() => res.destroy()));
      return;
    }
    if (state.stallOnce && !state.stalled) {
      state.stalled = true;
      res.write(payload.subarray(start, Math.min(payload.length, start + 64 * 1024)));
      return; // 挂起，等客户端空闲超时
    }
    res.end(payload.subarray(start));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
    await closed;
  }
}

/** 模拟 Electron net：每次从原始 URL 起跳、内部跟 302、保留 headers。 */
function makeAdapter(coreCalls: string[]): HttpAdapter {
  return {
    request({ url, headers, method = 'GET' }) {
      coreCalls.push(url);
      const responseCbs: ((r: HttpResponseLike) => void)[] = [];
      const errorCbs: ((e: Error) => void)[] = [];
      let current: http.ClientRequest | null = null;
      let aborted = false;
      const go = (u: string, count: number): void => {
        if (aborted) return;
        const req = http.request(u, { method, headers }, (res) => {
          const status = res.statusCode ?? 0;
          const loc = res.headers.location;
          if (status >= 300 && status < 400 && typeof loc === 'string' && count < 10) {
            res.resume();
            go(new URL(loc, u).toString(), count + 1);
            return;
          }
          const response: HttpResponseLike = {
            statusCode: status,
            headers: res.headers as Record<string, string | string[] | undefined>,
            on(event, cb) {
              (res as unknown as { on: (e: string, f: (...a: never[]) => void) => void }).on(
                event,
                cb as (...a: never[]) => void,
              );
            },
            pause: () => res.pause(),
            resume: () => res.resume(),
          };
          for (const cb of responseCbs) cb(response);
        });
        current = req;
        req.on('error', (e) => {
          if (!aborted) for (const cb of errorCbs) cb(e);
        });
        req.end();
      };
      go(url, 0);
      return {
        abort() {
          aborted = true;
          current?.destroy();
        },
        on(event, cb) {
          if (event === 'response') responseCbs.push(cb as (r: HttpResponseLike) => void);
          else errorCbs.push(cb as (e: Error) => void);
        },
      };
    },
  };
}

async function main(): Promise<void> {
  console.log('\n【T1】纯函数');
  {
    // Content-Range：正常 / 416 未满足 / 未知总量 / 坏形状
    ok(eq(parseContentRange('bytes 0-99/1000'), { start: 0, end: 99, total: 1000 }), 'T1-1 正常 Content-Range');
    ok(eq(parseContentRange('bytes */1000'), { start: -1, end: -1, total: 1000 }), 'T1-2 416 未满足的 Content-Range');
    ok(eq(parseContentRange('bytes 5-9/*'), { start: 5, end: 9, total: null }), 'T1-3 未知总量');
    ok(parseContentRange('nonsense') === null, 'T1-4 坏形状为 null');
    ok(parseContentRange(undefined) === null, 'T1-5 缺头为 null');
    ok(parseContentRange('') === null, 'T1-6 空串为 null');

    // part 键：稳定、随 sha 变化、仅 url 也稳定、只含 hex
    const k1 = updatePartKey({ sha512: 'AAAA', url: 'https://example/a.zip' });
    const k2 = updatePartKey({ sha512: 'AAAA', url: 'https://example/a.zip' });
    const k3 = updatePartKey({ sha512: 'BBBB', url: 'https://example/a.zip' });
    const k4 = updatePartKey({ url: 'https://example/a.zip' });
    const k5 = updatePartKey({ url: 'https://example/a.zip' });
    ok(k1 === k2, 'T1-7 同 sha/url 键稳定');
    ok(k1 !== k3, 'T1-8 换 sha 换键');
    ok(k4 === k5, 'T1-9 仅 url 时键稳定');
    ok(/^[0-9a-f]{16}$/.test(k1) && /^[0-9a-f]{16}$/.test(k4), 'T1-10 键为 16 位 hex', `${k1}/${k4}`);

    // 重试状态
    for (const s of [408, 429, 500, 502, 503, 599]) ok(isRetryableStatus(s), `T1-11 可重试 ${s}`);
    for (const s of [400, 401, 403, 404, 416, 301, 200]) ok(!isRetryableStatus(s), `T1-12 不重试 ${s}`);

    // sha512 归一化
    const hex = 'a'.repeat(128);
    const hexN = normalizeSha512(hex);
    ok(hexN.encoding === 'hex' && hexN.value === hex, 'T1-13 128 位 hex 识别为 hex');
    const b64 = Buffer.alloc(64, 7).toString('base64');
    const b64N = normalizeSha512(b64);
    ok(b64N.encoding === 'base64' && b64N.value === b64, 'T1-14 base64 原样保留');

    // 续传决策矩阵
    const cr = (start: number, total: number | null) => ({ start, end: start + 1, total });
    ok(decideResume({ status: 200, existingSize: 0, contentRange: null }) === 'append', 'T1-15 200 且无残件追加');
    ok(decideResume({ status: 200, existingSize: 10, contentRange: null }) === 'restart', 'T1-16 200 且有残件重下');
    ok(decideResume({ status: 206, existingSize: 10, contentRange: cr(10, 100) }) === 'append', 'T1-17 206 起点吻合追加');
    ok(decideResume({ status: 206, existingSize: 10, contentRange: cr(0, 100) }) === 'restart', 'T1-18 206 起点不吻合重下');
    ok(decideResume({ status: 416, existingSize: 100, contentRange: cr(-1, 100) }) === 'verify', 'T1-19 416 且已满进入校验');
    ok(decideResume({ status: 416, existingSize: 50, contentRange: cr(-1, 100) }) === 'restart', 'T1-20 416 且未满重下');
    ok(decideResume({ status: 404, existingSize: 0, contentRange: null }) === 'fail', 'T1-21 404 直接失败');
  }

  console.log('\n【T1b】残件清理（临时目录）');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-part-'));
    const now = Date.now();
    const A = 'a'.repeat(16);
    const B = 'b'.repeat(16);
    const C = 'c'.repeat(16);
    const write = (name: string, ageMs: number): void => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, 'x');
      const t = new Date(now - ageMs);
      fs.utimesSync(p, t, t);
    };
    write(`${A}.part`, 60_000);
    write(`${A}.meta.json`, 60_000);
    write(`${B}.part`, 60_000);
    write(`${B}.meta.json`, 60_000);
    write(`${C}.part`, 30 * 24 * 3600_000);
    let removed = await cleanupUpdateParts(dir, { keepKey: A, maxAgeMs: 14 * 24 * 3600_000, now });
    const names1 = new Set(fs.readdirSync(dir));
    ok(!names1.has(`${B}.part`) && !names1.has(`${B}.meta.json`), 'T1-22 keepKey 之外立即清掉');
    ok(names1.has(`${A}.part`) && names1.has(`${A}.meta.json`), 'T1-23 keepKey 保留');
    ok(!names1.has(`${C}.part`), 'T1-24 keepKey 模式下其它版本件一并清掉');
    removed += await cleanupUpdateParts(dir, { maxAgeMs: 14 * 24 * 3600_000, now });
    const names2 = new Set(fs.readdirSync(dir));
    ok(!names2.has(`${C}.part`), 'T1-25 无 keepKey 时按年龄清老件');
    ok(removed >= 3, 'T1-26 清理计数为正面值', String(removed));
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('\n【T2】resumableDownload 本地端到端');
  {
    const payload = makePayload(4 * 1024 * 1024);
    const sha = crypto.createHash('sha512').update(payload).digest('base64');

    // S1 断流续传 + 进度
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, interruptOnce: true, requests: [] };
      const progress: number[] = [];
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const dest = path.join(dir, 'out.zip');
        const r = await resumableDownload({
          url,
          destination: dest,
          partDir: path.join(dir, 'parts'),
          sha512: sha,
          adapter: makeAdapter(coreCalls),
          onProgress: (p) => progress.push(p.percent),
          maxAttempts: 3,
          retryDelaysMs: [10],
          idleTimeoutMs: 2000,
        });
        ok(fs.readFileSync(dest).equals(payload), 'T2-1 断流续传后文件逐字节一致');
        ok(r.attempts >= 2, 'T2-2 发生了重试', String(r.attempts));
        ok(
          r.resumedFrom > 0 && r.resumedFrom < payload.length,
          'T2-3 从已有偏移续传',
          String(r.resumedFrom),
        );
        ok(
          state.requests.length >= 2 &&
            state.requests[1].range === `bytes=${r.resumedFrom}-`,
          'T2-4 第二次请求带 Range 起点（与实际续传偏移一致）',
          JSON.stringify(state.requests.map((q) => q.range)),
        );
        ok(coreCalls.every((u) => u === url), 'T2-5 核心每次从原始 URL 发起（签名地址不落盘）');
        ok(
          progress.every((p, i) => i === 0 || p >= progress[i - 1] - 1e-9),
          'T2-6 进度单调不减',
        );
        const resumedPct = (r.resumedFrom / payload.length) * 100;
        ok(
          resumedPct > 0 &&
            progress.some((p) => p > 0 && Math.abs(p - resumedPct) <= 2),
          'T2-7 进度反映续传起点占比',
          `resumedPct=${resumedPct.toFixed(2)} progress=${progress.map((p) => p.toFixed(2)).join(',')}`,
        );
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S2 服务器忽略 Range（回 200 全量）
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, ignoreRange: true, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const partDir = path.join(dir, 'parts');
        const key = updatePartKey({ sha512: sha, url });
        fs.mkdirSync(partDir, { recursive: true });
        fs.writeFileSync(path.join(partDir, `${key}.part`), payload.subarray(0, 1024 * 1024));
        fs.writeFileSync(
          path.join(partDir, `${key}.meta.json`),
          JSON.stringify({ url, total: payload.length }),
        );
        const dest = path.join(dir, 'out.zip');
        await resumableDownload({
          url,
          destination: dest,
          partDir,
          sha512: sha,
          adapter: makeAdapter(coreCalls),
          maxAttempts: 2,
          retryDelaysMs: [10],
          idleTimeoutMs: 2000,
        });
        ok(fs.statSync(dest).size === payload.length, 'T2-8 忽略 Range 时不追加（大小正确）');
        ok(fs.readFileSync(dest).equals(payload), 'T2-9 忽略 Range 后仍逐字节一致');
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S3 416 且残件已满
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const partDir = path.join(dir, 'parts');
        const key = updatePartKey({ sha512: sha, url });
        fs.mkdirSync(partDir, { recursive: true });
        fs.writeFileSync(path.join(partDir, `${key}.part`), payload);
        fs.writeFileSync(
          path.join(partDir, `${key}.meta.json`),
          JSON.stringify({ url, total: payload.length }),
        );
        const dest = path.join(dir, 'out.zip');
        const r = await resumableDownload({
          url,
          destination: dest,
          partDir,
          sha512: sha,
          adapter: makeAdapter(coreCalls),
          maxAttempts: 1,
          retryDelaysMs: [10],
          idleTimeoutMs: 2000,
        });
        ok(r.bytes === payload.length && fs.readFileSync(dest).equals(payload), 'T2-10 416 已满直接校验通过');
        ok(
          state.requests.length === 1 && state.requests[0].range === `bytes=${payload.length}-`,
          'T2-11 已满时只发一次 Range 探测',
        );
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S4 404 不重试
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, notFound: true, requests: [] };
      await withServer(state, async (base) => {
        let msg = '';
        try {
          await resumableDownload({
            url: `${base}/asset`,
            destination: path.join(dir, 'out.zip'),
            partDir: path.join(dir, 'parts'),
            sha512: sha,
            adapter: makeAdapter(coreCalls),
            maxAttempts: 3,
            retryDelaysMs: [1],
            idleTimeoutMs: 2000,
          });
        } catch (e) {
          msg = (e as Error).message;
        }
        ok(msg.includes('下载失败') && msg.includes('404'), 'T2-12 404 立即失败', msg);
        ok(state.requests.length === 1, 'T2-13 404 不重试', String(state.requests.length));
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S5 sha512 不符 ⇒ 删残件
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const wrongSha = crypto.createHash('sha512').update('other').digest('base64');
      const state: ServedState = { payload, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const partDir = path.join(dir, 'parts');
        let msg = '';
        try {
          await resumableDownload({
            url,
            destination: path.join(dir, 'out.zip'),
            partDir,
            sha512: wrongSha,
            adapter: makeAdapter(coreCalls),
            maxAttempts: 2,
            retryDelaysMs: [1],
            idleTimeoutMs: 2000,
          });
        } catch (e) {
          msg = (e as Error).message;
        }
        const key = updatePartKey({ sha512: wrongSha, url });
        ok(msg.includes('sha512'), 'T2-14 sha 不符时报错', msg);
        ok(!fs.existsSync(path.join(partDir, `${key}.part`)), 'T2-15 sha 不符时残件被删除');
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S6 302 跳转：核心始终用原始 URL，适配器内部跟跳
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, redirect: true, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const dest = path.join(dir, 'out.zip');
        await resumableDownload({
          url,
          destination: dest,
          partDir: path.join(dir, 'parts'),
          sha512: sha,
          adapter: makeAdapter(coreCalls),
          maxAttempts: 2,
          retryDelaysMs: [10],
          idleTimeoutMs: 2000,
        });
        ok(fs.readFileSync(dest).equals(payload), 'T2-16 302 链后文件一致');
        ok(state.requests.some((q) => q.url === '/real'), 'T2-17 适配器确实跟了 302');
        ok(coreCalls.every((u) => u === url), 'T2-18 核心只把原始 URL 交给适配器');
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S7 空闲超时后续传
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, stallOnce: true, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const dest = path.join(dir, 'out.zip');
        const r = await resumableDownload({
          url,
          destination: dest,
          partDir: path.join(dir, 'parts'),
          sha512: sha,
          adapter: makeAdapter(coreCalls),
          maxAttempts: 2,
          retryDelaysMs: [1],
          idleTimeoutMs: 200,
        });
        ok(fs.readFileSync(dest).equals(payload), 'T2-19 空闲超时重试后文件一致');
        ok(r.attempts >= 2 && r.resumedFrom === 64 * 1024, 'T2-20 从挂起前的 64KB 续传', `${r.resumedFrom}`);
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S8 复制到目标失败 ⇒ 残件保留
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const partDir = path.join(dir, 'parts');
        const blocker = path.join(dir, 'blocker');
        fs.writeFileSync(blocker, 'x');
        let msg = '';
        try {
          await resumableDownload({
            url,
            destination: path.join(blocker, 'out.zip'),
            partDir,
            sha512: sha,
            adapter: makeAdapter(coreCalls),
            maxAttempts: 1,
            retryDelaysMs: [1],
            idleTimeoutMs: 2000,
          });
        } catch (e) {
          msg = (e as Error).message;
        }
        const key = updatePartKey({ sha512: sha, url });
        ok(msg.includes('写入更新文件失败'), 'T2-21 复制失败时如实报错', msg);
        ok(fs.statSync(path.join(partDir, `${key}.part`)).size === payload.length, 'T2-22 复制失败时残件保留');
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S9 取消 ⇒ 不发请求、残件保留
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const partDir = path.join(dir, 'parts');
        const key = updatePartKey({ sha512: sha, url });
        fs.mkdirSync(partDir, { recursive: true });
        fs.writeFileSync(path.join(partDir, `${key}.part`), payload.subarray(0, 1024));
        fs.writeFileSync(
          path.join(partDir, `${key}.meta.json`),
          JSON.stringify({ url, total: payload.length }),
        );
        let msg = '';
        try {
          await resumableDownload({
            url,
            destination: path.join(dir, 'out.zip'),
            partDir,
            sha512: sha,
            adapter: makeAdapter(coreCalls),
            cancellationToken: { cancellationRequested: true },
            maxAttempts: 2,
            retryDelaysMs: [1],
            idleTimeoutMs: 2000,
          });
        } catch (e) {
          msg = (e as Error).message;
        }
        ok(msg.includes('已取消'), 'T2-23 取消语义如实');
        ok(coreCalls.length === 0, 'T2-24 取消后未发网络请求');
        ok(fs.existsSync(path.join(partDir, `${key}.part`)), 'T2-25 取消后残件保留');
        // builder-util-runtime 的真实字段是 `cancelled`（不是 cancellationRequested）。
        let msg2 = '';
        try {
          await resumableDownload({
            url,
            destination: path.join(dir, 'out-2.zip'),
            partDir,
            sha512: sha,
            adapter: makeAdapter(coreCalls),
            cancellationToken: { cancelled: true },
            maxAttempts: 2,
            retryDelaysMs: [1],
            idleTimeoutMs: 2000,
          });
        } catch (e) {
          msg2 = (e as Error).message;
        }
        ok(msg2.includes('已取消') && coreCalls.length === 0, 'T2-26 builder-util 的 cancelled 字段同样生效');
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // S10 跨调用（模拟重启）续传
    {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-dl-'));
      const coreCalls: string[] = [];
      const state: ServedState = { payload, interruptOnce: true, requests: [] };
      await withServer(state, async (base) => {
        const url = `${base}/asset`;
        const partDir = path.join(dir, 'parts');
        let firstMsg = '';
        try {
          await resumableDownload({
            url,
            destination: path.join(dir, 'out-1.zip'),
            partDir,
            sha512: sha,
            adapter: makeAdapter(coreCalls),
            maxAttempts: 1,
            retryDelaysMs: [1],
            idleTimeoutMs: 2000,
          });
        } catch (e) {
          firstMsg = (e as Error).message;
        }
        ok(firstMsg.includes('断点继续'), 'T2-27 失败文案带断点提示', firstMsg);
        const dest = path.join(dir, 'out-2.zip');
        const r = await resumableDownload({
          url,
          destination: dest,
          partDir,
          sha512: sha,
          adapter: makeAdapter(coreCalls),
          maxAttempts: 3,
          retryDelaysMs: [1],
          idleTimeoutMs: 2000,
        });
        ok(fs.readFileSync(dest).equals(payload), 'T2-28 第二次调用（跨重启）续传成功');
        ok(r.resumedFrom > 0, 'T2-29 第二次调用确有续传偏移', String(r.resumedFrom));
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  console.log('\n【T4】auto-updater 接线（静态）');
  {
    const auto = readCode('apps/worker-ant-desktop/src/main/auto-updater.ts');
    const core = readCode('apps/worker-ant-desktop/src/main/core/resumable-download.ts');
    ok(/installResumableDownloader\(autoUpdater\)/.test(auto), 'T4-1 init 时安装续传下载器');
    ok(/disableDifferentialDownload = true/.test(auto), 'T4-2 关闭不可续的差分下载');
    ok(/path\.join\(app\.getPath\('userData'\), 'update-cache'\)/.test(auto), 'T4-3 残件落 userData/update-cache');
    ok(/sha512: options\?\.sha512/.test(auto), 'T4-4 透传 sha512');
    ok(/cancellationToken: options\?\.cancellationToken/.test(auto), 'T4-5 透传取消令牌');
    ok(
      /typeof executor\.download !== 'function'/.test(auto) && /续传降级为原生下载/.test(auto),
      'T4-6 内部缝隙缺失时降级为原生下载',
    );
    ok(/netSession/.test(auto), 'T4-7 与更新器共用 netSession');
    ok(/UPDATE_PART_MAX_AGE_MS = 14 \* 24 \* 3600_000/.test(auto), 'T4-8 残件保留 14 天');
    ok(!/https?\.get\(/.test(auto), 'T4-9 auto-updater 不自建 http 客户端');
    ok(!/https?\.get\(/.test(core) && /断点继续/.test(core), 'T4-10 续传核心无自建 http 且失败文案带断点提示');
  }

  console.log('\n【T3】Electron net 适配器（静态）');
  {
    const net = readCode('apps/worker-ant-desktop/src/main/core/update-download-net.ts');
    ok(/redirect:\s*'manual'/.test(net), 'T3-1 手动跟随重定向（保留 Range）');
    ok(/req\.on\('redirect'/.test(net), 'T3-2 监听 redirect 事件');
    ok(/req\.abort\(\)/.test(net), 'T3-3 跳转前终止旧请求');
    const max = /const MAX_REDIRECTS = (\d+)/.exec(net);
    ok(max != null && Number(max[1]) <= 10, 'T3-4 跳转次数有界且不超过 10');
    ok(/createRequire\(import\.meta\.url\)/.test(net) && /nodeRequire\('electron'\)/.test(net), 'T3-5 惰性 require electron（可被 tsx 加载）');
    ok(!/^import[^\n]*from\s+'electron'/m.test(net), 'T3-6 顶层不 import electron');
    ok(/session,/.test(net), 'T3-7 请求带 session 选项');
    ok(/go\(redirectUrl/.test(net), 'T3-8 重发仍走同一 headers（含 Range）闭包');
  }

  console.log('\n【Z】build pins');
  checkBuildPins(ok, { distDir: path.join(root, 'apps/worker-ant-desktop/dist') });

  console.log(`\n[rr_zx_20261205_1] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();

#!/usr/bin/env node
/**
 * 把 electron-builder 产出的更新清单与安装包发布到 Cloudflare R2（generic provider feed）。
 *
 * 背景（zx_20261126_1）：
 *   - Cloudflare Pages 单文件上限 25 MiB，装不下 110–145 MB 的安装包 ⇒ 官网只做落地页；
 *   - 更新源与产物放 R2 自定义域（默认 https://dl.workerant.cn/desktop/stable/）；
 *   - electron-builder.yml 的 `publish.provider=generic` 会把该 URL 写进包内 app-update.yml。
 *
 * 纪律：
 *   1. **默认 dry-run**：不传 `--upload` 只打印计划，绝不外发。
 *   2. **先产物、后清单**：latest*.yml 最后传，避免客户端拿到指向不存在文件的清单。
 *   3. **传前自校验**：逐件按 yml 里的 sha512/size 核对本地文件，不符即停。
 *   4. **中文文件名是合法输入**：electron-updater 用 `new URL()` 自动百分号编码；
 *      这里按 yml 原文做 R2 key（S3 key 存解码后的名字）。
 *   5. **不自动清理旧版本**：wrangler 没有 `r2 object list`，保留策略见 docs/DEPLOY.md。
 *
 * 用法：
 *   node scripts/publish-updates-r2.mjs                    # dry-run（默认）
 *   node scripts/publish-updates-r2.mjs --upload           # 真正上传
 *   node scripts/publish-updates-r2.mjs --verify           # 回读远端清单 + HEAD 文件大小
 *   node scripts/publish-updates-r2.mjs --release-dir /tmp/wa-update-check --dry-run
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

export const DEFAULT_BUCKET = 'worker-ant-releases';
export const DEFAULT_PREFIX = 'desktop/stable/';
export const DEFAULT_BASE_URL = 'https://dl.workerant.cn/desktop/stable/';
const DEFAULT_RELEASE_DIR = path.join(ROOT, 'apps/worker-ant-desktop/release');

const MANIFEST_RE = /^latest(-mac|-linux)?\.yml$/;

// ── 纯函数（rr 直接 import）────────────────────────────────────────────

function unquote(value) {
  const v = value.trim();
  if (
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'"))
  ) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * 解析 electron-builder 生成的 latest*.yml。
 * 只认它实际会写的字段（version / files[].url,sha512,size / path / sha512），
 * 不引入 YAML 依赖：格式固定、行式解析足够，且出错时能指名道姓。
 */
export function parseUpdateManifest(text) {
  const lines = String(text).split(/\r?\n/);
  const top = (key) => {
    for (const line of lines) {
      const m = line.match(new RegExp(`^${key}:\\s*(.+?)\\s*$`));
      if (m) return unquote(m[1]);
    }
    return null;
  };

  const files = [];
  let inFiles = false;
  let current = null;
  for (const line of lines) {
    if (/^files:\s*$/.test(line)) {
      inFiles = true;
      continue;
    }
    if (/^\S/.test(line)) {
      // 顶层键（version/path/sha512/releaseDate…）结束 files 段
      if (!/^files:/.test(line)) inFiles = false;
    }
    if (!inFiles) continue;

    const url = line.match(/^\s*-\s*url:\s*(.+?)\s*$/);
    if (url) {
      current = { url: unquote(url[1]) };
      files.push(current);
      continue;
    }
    const sha = line.match(/^\s*sha512:\s*(.+?)\s*$/);
    if (sha && current) {
      current.sha512 = unquote(sha[1]);
      continue;
    }
    const size = line.match(/^\s*size:\s*(\d+)\s*$/);
    if (size && current) {
      current.size = Number(size[1]);
    }
  }

  return {
    version: top('version'),
    path: top('path'),
    sha512: top('sha512'),
    files,
  };
}

/** 清单文件名 → 通道名（latest.yml / latest-mac.yml / latest-linux.yml）。 */
export function manifestChannel(filename) {
  if (filename === 'latest.yml') return 'latest';
  if (filename === 'latest-mac.yml') return 'mac';
  if (filename === 'latest-linux.yml') return 'linux';
  return null;
}

/** yml 必须短缓存；产物长期缓存（文件名含版本，天然不可变）。 */
export function cacheControlFor(filename) {
  return MANIFEST_RE.test(filename) ? 'no-store' : 'public, max-age=31536000, immutable';
}

export function contentTypeFor(filename) {
  if (MANIFEST_RE.test(filename)) return 'text/yaml; charset=utf-8';
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.zip':
      return 'application/zip';
    case '.dmg':
      return 'application/x-apple-diskimage';
    case '.exe':
      return 'application/vnd.microsoft.portable-executable';
    case '.deb':
      return 'application/vnd.debian.binary-package';
    case '.appimage':
      return 'application/octet-stream';
    case '.blockmap':
      return 'application/octet-stream';
    default:
      return 'application/octet-stream';
  }
}

export function sha512Base64(filePath) {
  const hash = createHash('sha512');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('base64');
}

/**
 * 从 release 目录收集并校验发布计划。
 * 返回 { items, manifests }：
 *   items = [{ key, source, contentType, cacheControl, kind }]，按“产物 → blockmap → 清单”排序。
 */
export function buildUploadPlan({
  releaseDir = DEFAULT_RELEASE_DIR,
  bucket = DEFAULT_BUCKET,
  prefix = DEFAULT_PREFIX,
} = {}) {
  if (!fs.existsSync(releaseDir)) {
    throw new Error(`release 目录不存在：${releaseDir}`);
  }
  const names = fs.readdirSync(releaseDir).sort();
  const manifestNames = names.filter((n) => MANIFEST_RE.test(n));
  if (manifestNames.length === 0) {
    throw new Error(
      `没有 latest*.yml：请先用带 publish 配置的 electron-builder 构建（如 pnpm dist:mac），` +
        `或检查 electron-builder.yml 的 publish.url`,
    );
  }

  const manifests = [];
  const artifactNames = new Set();
  for (const name of manifestNames) {
    const text = fs.readFileSync(path.join(releaseDir, name), 'utf-8');
    const parsed = parseUpdateManifest(text);
    if (!parsed.version) {
      throw new Error(`${name} 缺 version 字段`);
    }
    const files = parsed.files.length > 0 ? parsed.files.map((f) => f.url) : parsed.path ? [parsed.path] : [];
    if (files.length === 0) {
      throw new Error(`${name} 没有 files[].url / path，无法确定要上传的产物`);
    }
    for (const file of files) artifactNames.add(file);
    manifests.push({ name, channel: manifestChannel(name), ...parsed });
  }

  if (artifactNames.size === 0) {
    throw new Error('清单未引用任何产物');
  }

  // 逐件核对 sha512 / size：清单说是什么，磁盘上就得是什么。
  const verified = [];
  for (const name of artifactNames) {
    const full = path.join(releaseDir, name);
    if (!fs.existsSync(full)) {
      throw new Error(`清单引用的产物不存在：${name}`);
    }
    const size = fs.statSync(full).size;
    const hash = sha512Base64(full);
    const entries = manifests
      .flatMap((m) => m.files)
      .filter((f) => f.url === name);
    for (const entry of entries) {
      if (entry.sha512 && entry.sha512 !== hash) {
        throw new Error(`${name} sha512 与清单不符（清单 ${entry.sha512.slice(0, 16)}…，本地 ${hash.slice(0, 16)}…）`);
      }
      if (entry.size != null && entry.size !== size) {
        throw new Error(`${name} 大小与清单不符（清单 ${entry.size}，本地 ${size}）`);
      }
    }
    verified.push({ name, size, hash });
  }

  const items = [];
  const push = (name, kind) => {
    const full = path.join(releaseDir, name);
    if (!fs.existsSync(full)) return false;
    items.push({
      key: `${prefix}${name}`,
      source: full,
      size: fs.statSync(full).size,
      contentType: contentTypeFor(name),
      cacheControl: cacheControlFor(name),
      kind,
    });
    return true;
  };

  // 产物在前；blockmap 紧随其后；清单最后。
  for (const name of [...artifactNames].sort()) push(name, 'artifact');
  for (const name of [...artifactNames].sort()) push(`${name}.blockmap`, 'blockmap');
  for (const m of manifests) push(m.name, 'manifest');

  return { items, manifests, verified, bucket };
}

// ── CLI ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = {
    releaseDir: DEFAULT_RELEASE_DIR,
    bucket: DEFAULT_BUCKET,
    prefix: DEFAULT_PREFIX,
    baseUrl: DEFAULT_BASE_URL,
    upload: false,
    verify: false,
    dryRun: false,
    version: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--upload') opts.upload = true;
    else if (a === '--verify') opts.verify = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--release-dir') opts.releaseDir = path.resolve(argv[++i]);
    else if (a === '--bucket') opts.bucket = argv[++i];
    else if (a === '--prefix') opts.prefix = argv[++i];
    else if (a === '--base-url') opts.baseUrl = argv[++i];
    else if (a === '--version') opts.version = argv[++i];
    else if (a === '-h' || a === '--help') {
      console.log(
        [
          '用法: node scripts/publish-updates-r2.mjs [--upload] [--verify] [--dry-run]',
          '  --release-dir <dir>  electron-builder 输出目录（默认 apps/worker-ant-desktop/release）',
          '  --bucket <name>      R2 桶（默认 worker-ant-releases）',
          '  --prefix <path>      桶内前缀（默认 desktop/stable/）',
          '  --base-url <url>     回读校验用的公开地址（默认 https://dl.workerant.cn/desktop/stable/）',
          '  --version <v>        限定版本，不一致即停',
          '  --upload             真正上传（缺省只打印计划）',
          '  --verify             回读远端 latest*.yml 并 HEAD 产物大小',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  // 默认 dry-run；显式 --upload 才外发。
  opts.dryRun = !opts.upload || opts.dryRun;
  return opts;
}

function humanSize(bytes) {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function resolveNpx() {
  return process.platform === 'win32' ? 'npx.cmd' : 'npx';
}

function r2Put({ bucket, item }) {
  const args = [
    '--yes',
    'wrangler@4',
    'r2',
    'object',
    'put',
    `${bucket}/${item.key}`,
    '--file',
    item.source,
    '--content-type',
    item.contentType,
    '--cache-control',
    item.cacheControl,
    '--remote',
  ];
  execFileSync(resolveNpx(), args, { stdio: 'inherit' });
}

async function verifyRemote({ baseUrl, expectedVersion }) {
  const channels = ['latest-mac.yml', 'latest.yml', 'latest-linux.yml'];
  const url = (name) => `${baseUrl.replace(/\/$/, '')}/${name}`;
  let checked = 0;
  let okCount = 0;
  const failures = [];
  for (const channel of channels) {
    const target = `${url(channel)}?t=${Date.now().toString(32)}`;
    let res;
    try {
      res = await fetch(target, { method: 'GET', headers: { 'cache-control': 'no-cache' } });
    } catch (err) {
      failures.push(`${channel}: 请求失败 ${err?.message ?? err}`);
      continue;
    }
    if (res.status === 404) {
      console.log(`  ${channel}: 未发布（404），跳过`);
      continue;
    }
    if (!res.ok) {
      failures.push(`${channel}: HTTP ${res.status}`);
      continue;
    }
    checked++;
    const parsed = parseUpdateManifest(await res.text());
    if (expectedVersion && parsed.version !== expectedVersion) {
      failures.push(`${channel}: 远端 version=${parsed.version}，期望 ${expectedVersion}`);
      continue;
    }
    let fileOk = true;
    for (const file of parsed.files) {
      const head = await fetch(url(file.url), { method: 'HEAD' });
      if (!head.ok) {
        failures.push(`${channel}: ${file.url} HEAD ${head.status}`);
        fileOk = false;
        continue;
      }
      const len = Number(head.headers.get('content-length'));
      if (file.size != null && len !== file.size) {
        failures.push(`${channel}: ${file.url} 大小 ${len}，清单 ${file.size}`);
        fileOk = false;
      }
    }
    if (fileOk) {
      okCount++;
      console.log(
        `  ${channel}: version=${parsed.version}，${parsed.files.length} 个文件可达且大小一致`,
      );
    }
  }
  if (failures.length > 0) {
    for (const f of failures) console.error(`  [失败] ${f}`);
    throw new Error(`远端校验失败（${failures.length} 项）`);
  }
  if (checked === 0) {
    throw new Error('远端没有任何 latest*.yml 可校验：先上传再 --verify');
  }
  return { checked: okCount };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log(`[updates] release 目录：${opts.releaseDir}`);
  console.log(`[updates] 目标：r2://${opts.bucket}/${opts.prefix}`);
  console.log(`[updates] 公开地址：${opts.baseUrl}`);

  const plan = buildUploadPlan({
    releaseDir: opts.releaseDir,
    bucket: opts.bucket,
    prefix: opts.prefix,
  });

  if (opts.version) {
    for (const m of plan.manifests) {
      if (m.version !== opts.version) {
        throw new Error(`${m.name} version=${m.version}，与 --version ${opts.version} 不符`);
      }
    }
  }

  console.log(`\n[updates] 计划（${plan.items.length} 个对象）：`);
  let total = 0;
  for (const item of plan.items) {
    total += item.size;
    console.log(
      `  ${item.kind.padEnd(8)} ${humanSize(item.size).padStart(10)}  ${item.key}`,
    );
    console.log(`             ${item.contentType} | ${item.cacheControl}`);
  }
  console.log(`[updates] 合计 ${humanSize(total)}；版本 ${[...new Set(plan.manifests.map((m) => m.version))].join(', ')}`);
  console.log(`[updates] 已按清单核对 sha512/大小：${plan.verified.length} 个产物`);

  if (opts.upload && !opts.dryRun) {
    // 顺序保证：产物（artifact/blockmap）先，清单最后；items 已在 buildUploadPlan 排好。
    for (const item of plan.items) {
      console.log(`\n[updates] 上传 ${item.key}`);
      r2Put({ bucket: opts.bucket, item });
    }
    console.log(`\n[updates] 上传完成：${plan.items.length} 个对象`);
  } else {
    console.log('\n[updates] DRY RUN：未上传（加 --upload 才外发）');
  }

  if (opts.verify) {
    console.log('\n[updates] 回读校验：');
    const expected = opts.version ?? plan.manifests[0]?.version ?? null;
    await verifyRemote({ baseUrl: opts.baseUrl, expectedVersion: expected });
    console.log('[updates] 回读校验通过');
  }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((err) => {
    console.error(`[updates] 失败：${err?.message ?? err}`);
    process.exit(1);
  });
}

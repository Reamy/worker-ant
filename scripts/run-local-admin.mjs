#!/usr/bin/env node
/**
 * zx_20261220_1 S3：启动本地管理端 Electron 应用（先编主进程，再无沙箱/无提权拉起）。
 * 用法：node scripts/run-local-admin.mjs [--no-build]
 */
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN = path.join(ROOT, 'apps', '_local-admin');
const bin = (name) => path.join(ROOT, 'apps', 'worker-ant-desktop', 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name);
const skipBuild = process.argv.includes('--no-build');
const buildOnly = process.argv.includes('--build-only');

if (!skipBuild) {
  const build = spawnSync(
    bin('tsup'),
    ['src/main.ts', '--format', 'esm', '--platform', 'node', '--target', 'node20', '--external', 'electron', '--out-dir', 'dist', '--clean'],
    { cwd: ADMIN, stdio: 'inherit' },
  );
  if (build.status !== 0) process.exit(build.status ?? 1);
}
if (buildOnly) process.exit(0);
// Electron 日志过滤（仅过滤 macOS 输入法框架已知无害噪声一行，其余 stderr 原样透传）：
//   Electron[pid:tid] error messaging the mach port for IMKCFRunLoopWakeUpReliable
//   来源：macOS 15+ InputMethodKit 在窗口/输入源切换时向已销毁的 mach port 发唤醒消息，非本应用异常。
const IMK_NOISE_RE = /error messaging the mach port for IMKCFRunLoopWakeUpReliable/;
const child = spawn(bin('electron'), [ADMIN], { cwd: ROOT, stdio: ['inherit', 'pipe', 'pipe'] });
function pipeFiltered(stream, dest, filter) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i + 1);
      buf = buf.slice(i + 1);
      if (filter(line)) dest.write(line);
    }
  });
  stream.on('end', () => { if (buf && filter(buf)) dest.write(buf); });
}
pipeFiltered(child.stdout, process.stdout, () => true);
pipeFiltered(child.stderr, process.stderr, (line) => !IMK_NOISE_RE.test(line));
child.on('exit', (code, signal) => { process.exit(code ?? (signal ? 1 : 0)); });

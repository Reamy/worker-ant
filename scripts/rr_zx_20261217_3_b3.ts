/**
 * zx_20261217_3 B3 受控回归（桌面侧）：MCP 服务「禁用/启用」UI 与禁用后不注入（M-23）。
 *
 * 覆盖：G1 McpPage 明确禁用/启用文案与错误可见反馈（不再叫删除、不再静默吞错）；G2 桌面取 MCP 清单走 active-only（默认 API 已过滤 disabled）；G3 ANS 侧接线钉住（disable/enable 接口、health-check/refresh 拒用户禁用、DELETE 置 user_disabled）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins, stripKeepingLines } from './lib/rr-pins.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const CODE = (rel: string): string => stripKeepingLines(fs.readFileSync(path.join(root, rel), 'utf-8')).join('\n');

function groupG1(): void {
  console.log('\n【G1】McpPage 禁用/启用语义与反馈');
  const src = CODE(`${A}/renderer/src/pages/McpPage.tsx`);
  ok(src.includes("ansProxy.post(`/api/v1/mcp/${m.id}/disable`)") && src.includes("ansProxy.post(`/api/v1/mcp/${m.id}/enable`)"),
    'G1-1 禁用/启用走 disable/enable 接口');
  ok(src.includes('aria-label="禁用"') && src.includes('aria-label="启用"'), 'G1-2 按钮叫禁用/启用');
  ok(!src.includes('aria-label="删除"') && !src.includes('handleDelete'), 'G1-3 旧删除按钮已移除');
  ok(/notifyDialog\(\{ title: '禁用失败'/.test(src) && /notifyDialog\(\{ title: '启用失败'/.test(src), 'G1-4 禁用/启用失败有可见反馈（不再 catch {} 吞错）');
  ok(src.includes('任务不会获取/注入'), 'G1-5 已禁用行明示任务不会获取/注入');
  ok(src.includes("title: `禁用「${m.name}」`"), 'G1-6 禁用确认文案点明服务名');
}

function groupG2(): void {
  console.log('\n【G2】禁用后不注入');
  const res = CODE(`${A}/src/main/core/tools/resource.ts`);
  ok(res.includes("'/api/v1/mcp/'") && !res.includes('/api/v1/mcp/?all=1'), 'G2-1 桌面工具清单取默认列表（ANS 默认只返回 status != disabled）');
  const ansRoutes = CODE('apps/ans-server/src/routes/mcp.ts');
  ok(ansRoutes.includes("WHERE status != 'disabled'"), 'G2-2 ANS 列表默认过滤 disabled（禁用即不可被任务获取）');
  ok(/WHERE status = 'active'/.test(CODE('apps/ans-server/src/routes/mcp-proxy.ts')), 'G2-3 代理清单只取 active');
  ok(/status = 'active'/.test(CODE('apps/ans-server/src/routes/mcp-gateway.ts')), 'G2-4 网关代理只取 active');
}

function groupG3(): void {
  console.log('\n【G3】ANS 禁用/启用与防复活接线');
  const ansRoutes = CODE('apps/ans-server/src/routes/mcp.ts');
  ok(ansRoutes.includes(".post('/:id/disable'") && ansRoutes.includes(".post('/:id/enable'"), 'G3-1 disable/enable 路由在位');
  ok(ansRoutes.includes('user_disabled = 1') && ansRoutes.includes('user_disabled = 0'), 'G3-2 用户禁用标记写入/清除');
  ok(/user_disabled\) === 1\)\s*\{\s*throw new AppError\(ErrorCode\.INVALID_REQUEST/.test(ansRoutes) || (ansRoutes.match(/user_disabled\) === 1/g) ?? []).length >= 2,
    'G3-3 health-check 与 refresh 拒用户禁用服务且不复活');
  ok(/status = 'disabled', user_disabled = 1/.test(ansRoutes), 'G3-4 DELETE 兼容语义=禁用（user_disabled=1）');
  const sched = CODE('apps/ans-server/src/services/health-check-scheduler.ts');
  ok(/Number\(server\.user_disabled\) === 1\)\s*continue/.test(sched), 'G3-5 健康检查调度器跳过用户禁用行');
  const schema = CODE('apps/ans-server/src/db/schema.ts');
  ok(schema.includes('user_disabled INTEGER NOT NULL DEFAULT 0'), 'G3-6 schema 含 user_disabled 列与旧库迁移');
}

async function main(): Promise<void> {
  console.log('== zx_20261217_3 B3: MCP 禁用/启用语义（M-23）==');
  checkBuildPins(ok);
  groupG1();
  groupG2();
  groupG3();
  console.log(`\n[rr_zx_20261217_3_b3] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

void main();

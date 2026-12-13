/**
 * zx_20261204_3「省·器·队」受控回归。
 *
 * 分组（与方案 §5–§7 一一对应）：
 *   A 省：工具结果折叠（证据不折 / 头尾关键行 / shadow 逐字不变 / 回取 / 仓有界）
 *   B 器：Provider 描述符与账号/凭据（S4–S6；随批二补齐）
 *   C 队：项目级组队计划（S7–S9；随批三补齐）
 *
 * 纪律：直引生产纯函数；两只标本；断言不写"只为下一轮"的字面量；build 由 checkBuildPins 派生核对。
 */
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildNotOlderThan, checkBuildPins } from './lib/rr-pins.js';
import { writeExecutionMetrics } from '../apps/worker-ant-desktop/src/main/core/exec-metrics.js';
import { buildTools } from '../apps/worker-ant-desktop/src/main/core/agent-executor.js';
import fs from 'node:fs';
import {
  CLOUD_ACCOUNT_PROVIDERS,
  accountConfigProblem,
  createCloudAccount,
  credentialKeyFor,
  ensureLegacyCredentialAccount,
  listCloudAccounts,
  providerIdFor,
  sanitizeAccountConfig,
} from '../apps/worker-ant-desktop/src/main/core/device-cloud-accounts.js';
import {
  PROVIDER_DESCRIPTORS,
  descriptorOf,
  missingCredentialFields,
  supportedProviderIds,
} from '../apps/worker-ant-desktop/src/main/core/providers/provider-descriptors.js';
import { SUPPORTED_PROVIDER_IDS } from '../apps/worker-ant-desktop/src/main/core/providers/provider-catalog.js';
import { buildTeamPlan } from '../apps/worker-ant-desktop/src/main/core/team-plan.js';
import { teamPlanImpact } from '../apps/worker-ant-desktop/src/main/core/team-plan-impact.js';
import type { AnsNode } from '../packages/shared-types/src/nodes.js';
import type { NodeDispatchRecord } from '../apps/worker-ant-desktop/src/main/core/node-dispatch-log.js';
import {
  FOLDABLE_TOOL_NAMES,
  TOOL_FOLD_LIMITS,
  foldToolResult,
  makeFoldHandle,
  parseToolFoldMode,
  readToolFoldMode,
} from '../apps/worker-ant-desktop/src/main/core/tool-result-fold.js';
import { ToolOutputStore } from '../apps/worker-ant-desktop/src/main/core/tool-output-store.js';
import { wrapToolsWithFold } from '../apps/worker-ant-desktop/src/main/core/tool-result-fold-wire.js';
import { makeRetrieveTool } from '../apps/worker-ant-desktop/src/main/core/tools/tool-output.js';
import { toolFoldImpact } from '../apps/worker-ant-desktop/src/main/core/tool-fold-impact.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';

/** 造一条足够长的 shell 输出（含错误行与噪声行）。 */
function longShellOutput(): string {
  const lines: string[] = [];
  for (let i = 0; i < 220; i++) lines.push(`info: 处理第 ${i} 项，一切正常`);
  lines[120] = 'error: 第 120 项失败：timeout after 30s';
  lines[121] = 'warn: 将重试一次';
  return JSON.stringify({ exitCode: 1, stdout: lines.join('\n'), stderr: 'fatal: upstream closed\n', error: '命令失败' });
}

function longText(): string {
  const lines: string[] = [];
  for (let i = 0; i < 300; i++) lines.push(`line ${i}: 普通日志`);
  lines[150] = 'ERROR: 关键错误在这里';
  return lines.join('\n');
}

function fakeTools(raw: string, text: string): Record<string, unknown> {
  return {
    execute_command: {
      description: 'fake',
      parameters: { type: 'object' },
      execute: async () => raw,
    },
    read_file: {
      description: 'fake',
      parameters: { type: 'object' },
      execute: async () => text,
    },
    write_file: {
      description: 'fake',
      parameters: { type: 'object' },
      execute: async () => '{"ok":true}',
    },
  };
}

async function sectionA(): Promise<void> {
  console.log('\n【A】省：工具结果折叠');

  // A1 模式词表：脏值/缺省一律 shadow（不猜用户想开）
  eq(parseToolFoldMode('on'), 'on', 'A1-1 on 原样');
  eq(parseToolFoldMode('SHADOW'), 'shadow', 'A1-2 大小写归一');
  eq(parseToolFoldMode('yes'), 'shadow', 'A1-3 脏值回 shadow');
  eq(parseToolFoldMode(undefined), 'shadow', 'A1-4 缺省回 shadow');
  const dbOn = { prepare: () => ({ get: () => ({ value: 'on' }) }) } as never;
  const dbGone = { prepare: () => ({ get: () => undefined }) } as never;
  eq(readToolFoldMode(dbOn), 'on', 'A1-5 设置读 on');
  eq(readToolFoldMode(dbGone), 'shadow', 'A1-6 无设置回 shadow');

  // A2 证据不折：read_file / 错误码 / 权限标记
  const readFileRaw = longText();
  eq(foldToolResult({ toolName: 'read_file', result: readFileRaw, taskId: 't', seq: 1 }).handle, null, 'A2-1 read_file 永不折');
  const errorOnly = JSON.stringify({ error: 'x'.repeat(TOOL_FOLD_LIMITS.minChars + 100) });
  eq(foldToolResult({ toolName: 'execute_command', result: errorOnly, taskId: 't', seq: 2 }).handle, null, 'A2-2 纯 error 不折');
  const privileged = JSON.stringify({ requires_privilege: true, command: 'x'.repeat(5000) });
  eq(foldToolResult({ toolName: 'execute_command', result: privileged, taskId: 't', seq: 3 }).handle, null, 'A2-3 权限标记不折');
  const deny = JSON.stringify({ deny_kind: 'destructive', error: 'x'.repeat(5000) });
  eq(foldToolResult({ toolName: 'execute_command', result: deny, taskId: 't', seq: 4 }).handle, null, 'A2-4 拒绝标记不折');

  // A3 长 shell：折 stdout，保留 error / exitCode，stderr 短则原样
  const shellRaw = longShellOutput();
  const shellFold = foldToolResult({ toolName: 'execute_command', result: shellRaw, taskId: 'task-abcdef12', seq: 7 });
  ok(shellFold.handle === makeFoldHandle('task-abcdef12', 7), 'A3-1 handle 由 taskId+seq 派生', String(shellFold.handle));
  ok(shellFold.kind === 'json', 'A3-2 JSON 结果按 json 折', shellFold.kind);
  ok(shellFold.foldedChars < shellFold.rawChars, 'A3-3 折叠后确实更短', `${shellFold.rawChars} -> ${shellFold.foldedChars}`);
  const parsed = JSON.parse(shellFold.text) as Record<string, unknown>;
  eq(parsed.exitCode, 1, 'A3-4 exitCode 原样保留');
  eq(parsed.error, '命令失败', 'A3-5 error 原样保留');
  eq(parsed.stderr, 'fatal: upstream closed\n', 'A3-6 短 stderr 不折');
  ok(typeof parsed.stdout === 'string' && parsed.stdout.includes('省略'), 'A3-7 长 stdout 已折叠并标注');
  ok(typeof parsed.stdout === 'string' && parsed.stdout.includes('error: 第 120 项失败'), 'A3-8 关键错误行进折叠文本');

  // A4 长纯文本：头/尾/关键行/计数
  const textFold = foldToolResult({ toolName: 'search_content', result: longText(), taskId: 't', seq: 9 });
  ok(textFold.handle != null && textFold.kind === 'text', 'A4-1 长文本被折', textFold.kind);
  ok(textFold.text.includes('ERROR: 关键错误在这里'), 'A4-2 关键行保留');
  ok(textFold.text.includes('line 0:'), 'A4-3 头部保留');
  ok(textFold.text.includes('line 299:'), 'A4-4 尾部保留');
  ok(/省略 \d+ 行/.test(textFold.text), 'A4-5 省略行数可读');
  ok(textFold.foldedChars < textFold.rawChars, 'A4-6 文本折叠确实更短');

  // A5 短结果不折（低于阈值）
  eq(foldToolResult({ toolName: 'execute_command', result: '{"exitCode":0,"stdout":"ok"}', taskId: 't', seq: 10 }).handle, null, 'A5-1 短结果不折');

  // A6 原文仓：存取 / 未命中 / 逐出
  const store = new ToolOutputStore();
  ok(store.put('h-a-0001', 'raw-text'), 'A6-1 put 成功');
  eq(store.get('h-a-0001'), 'raw-text', 'A6-2 get 回原文');
  eq(store.get('nope'), null, 'A6-3 未命中回 null');
  const tiny = new ToolOutputStore(10);
  ok(tiny.put('h-1', '123456'), 'A6-4 小仓第一条可存');
  ok(tiny.put('h-2', 'abcdef'), 'A6-5 小仓第二条可存');
  eq(tiny.get('h-1'), null, 'A6-6 超限逐出最旧');
  eq(tiny.get('h-2'), 'abcdef', 'A6-7 新的仍在');
  ok(tiny.stats().evicted >= 1, 'A6-8 evicted 计数');

  // A7 回取工具：命中回片段，未命中如实说
  const retrieve = makeRetrieveTool(store) as unknown as { execute: (a: unknown) => Promise<string> };
  const hit = JSON.parse(await retrieve.execute({ handle: 'h-a-0001', offset: 0, limit: 4 }));
  eq(hit.text, 'raw-', 'A7-1 回取按 offset/limit');
  eq(hit.nextOffset, 4, 'A7-2 nextOffset 可续');
  const miss = JSON.parse(await retrieve.execute({ handle: 'missing' }));
  ok(typeof miss.error === 'string' && miss.error.includes('不可回取'), 'A7-3 未命中如实说不可回取');

  // A8 接线：off 原样 / shadow 逐字 / on 折叠且注册回取
  const raw = longShellOutput();
  const text = longText();
  const rawTools = fakeTools(raw, text);
  const off = wrapToolsWithFold(rawTools as never, { taskId: 't-off', mode: 'off' });
  ok(off.tools === (rawTools as never), 'A8-1 off 原样返回同一对象');
  eq(off.run, null, 'A8-2 off 不建 run');

  const shadow = wrapToolsWithFold(fakeTools(raw, text) as never, { taskId: 't-shadow', mode: 'shadow' });
  const shadowExec = (shadow.tools as unknown as Record<string, { execute: () => Promise<string> }>).execute_command.execute;
  ok((await shadowExec()) === raw, 'A8-3 shadow 模型看到的与原文逐字相同');
  ok((shadow.run?.stats().foldedCalls ?? 0) >= 1, 'A8-4 shadow 仍记账');
  ok(!('retrieve_tool_output' in (shadow.tools as object)), 'A8-5 shadow 不注册回取工具');

  const on = wrapToolsWithFold(fakeTools(raw, text) as never, { taskId: 't-on', mode: 'on' });
  const onExec = (on.tools as unknown as Record<string, { execute: () => Promise<string> }>).execute_command.execute;
  const onText = await onExec();
  ok(onText !== raw && onText.length < raw.length, 'A8-6 on 返回折叠文本');
  ok('retrieve_tool_output' in (on.tools as object), 'A8-7 on 注册回取工具');
  const s = on.run?.stats();
  eq(s?.calls, 1, 'A8-8 可折工具调用计数');
  eq(s?.foldedCalls, 1, 'A8-9 折叠次数');
  ok((s?.rawChars ?? 0) > (s?.foldedChars ?? 0), 'A8-10 原始字符大于折叠后');
  ok(store !== on.run?.store, 'A8-11 每 run 独立仓', '');

  // A9 实绩账：on 与 shadow 分开算，坏 JSON 跳过，分母 0 回 null
  // zx_20261205_3 C2：省比只算 completed 样本；暂停/失败单列 partial（旧夹具补 status）。
  const rows = [
    { status: 'completed', context_json: JSON.stringify({ execution_metrics: { tool_fold: { mode: 'on', rawChars: 1000, foldedChars: 400 } } }) },
    { status: 'completed', context_json: JSON.stringify({ execution_metrics: { tool_fold: { mode: 'on', rawChars: 500, foldedChars: 300 } } }) },
    { status: 'completed', context_json: JSON.stringify({ execution_metrics: { tool_fold: { mode: 'shadow', rawChars: 900, foldedChars: 100 } } }) },
    { status: 'completed', context_json: JSON.stringify({ execution_metrics: { tool_fold: { mode: 'off', rawChars: 0, foldedChars: 0 } } }) },
    { status: 'completed', context_json: '{bad json' },
  ];
  const impact = toolFoldImpact({ prepare: () => ({ all: () => rows }) } as never);
  eq(impact.tasks, 4, 'A9-1 有账任务数');
  eq(impact.on.tasks, 2, 'A9-2 on 单独计数');
  eq(impact.on.rawChars, 1500, 'A9-3 on 原始字符合计');
  eq(impact.on.foldedChars, 700, 'A9-4 on 折叠后合计');
  eq(impact.on.savedRatio, 0.5333, 'A9-5 on 省比');
  eq(impact.shadow.tasks, 1, 'A9-6 shadow 单独计数（不并入 on）');
  eq(impact.off.tasks, 1, 'A9-7 off 计数');
  eq(impact.skipped, 1, 'A9-8 坏 JSON 计入 skipped');
  eq(toolFoldImpact({ prepare: () => ({ all: () => [] }) } as never).on.savedRatio, null, 'A9-9 空库不除零');
  const partialImpact = toolFoldImpact({
    prepare: () => ({ all: () => [{ status: 'paused', context_json: JSON.stringify({ execution_metrics: { tool_fold: { mode: 'on', rawChars: 2000, foldedChars: 800 } } }) }] }),
  } as never);
  eq(partialImpact.partial.tasks, 1, 'A9-10 暂停样本进 partial 桶');
  eq(partialImpact.on.tasks, 0, 'A9-11 partial 不计入 completed 的 on 桶');
  eq(partialImpact.partial.on, 1, 'A9-12 partial 桶按 mode 分列');

  // A10 唯一写口：tool_fold 落账且不抹兄弟键
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
  d.prepare("INSERT INTO wa_tasks (id, context_json) VALUES ('t1', ?)").run(JSON.stringify({ keep: 'sibling', execution_metrics: { old: 1 } }));
  writeExecutionMetrics(d as never, 't1', {
    archetype: 'code', stepsUsed: 3, totalTokens: 100, hasDeliverable: true,
    toolFold: { mode: 'on', calls: 2, foldedCalls: 1, rawChars: 9000, foldedChars: 3000, storeEntries: 1, storeBytes: 9000, evicted: 0 },
  });
  const ctxAfter = JSON.parse((d.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json: string }).context_json) as Record<string, any>;
  eq(ctxAfter.keep, 'sibling', 'A10-1 兄弟键保留');
  eq(ctxAfter.execution_metrics.old, 1, 'A10-2 既有 metrics 保留');
  eq(ctxAfter.execution_metrics.tool_fold.mode, 'on', 'A10-3 tool_fold 落账');
  eq(ctxAfter.execution_metrics.tool_fold.foldedChars, 3000, 'A10-4 折叠字符落账');

  // A11 生产接线：`buildTools` 出口真的按设置装配（不是只有纯模块）
  const settingsDb = new DatabaseSync(':memory:');
  settingsDb.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  settingsDb.prepare("INSERT INTO wa_settings (key, value) VALUES ('engine.tool_result_fold', 'on')").run();
  const wiredOn = buildTools({ db: settingsDb } as never, 'wired-task', 'p', os.tmpdir()) as unknown as Record<string, unknown>;
  ok('retrieve_tool_output' in wiredOn, 'A11-1 on 时 buildTools 注册回取工具');
  const settingsShadow = new DatabaseSync(':memory:');
  settingsShadow.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  const wiredShadow = buildTools({ db: settingsShadow } as never, 'wired-shadow', 'p', os.tmpdir()) as unknown as Record<string, unknown>;
  ok(!('retrieve_tool_output' in wiredShadow), 'A11-2 无设置（缺省 shadow）不注册回取工具');
}

function sectionB(): void {
  console.log('\n【B】器：Provider 描述符 / 账号 / 凭据');

  // B1 三处真源同源：描述符 = catalog = 账号模型
  const ids = supportedProviderIds();
  eq([...ids].sort(), ['homeassistant', 'midea', 'miot', 'tuya'], 'B1-1 描述符四家');
  eq([...SUPPORTED_PROVIDER_IDS].sort(), [...ids].sort(), 'B1-2 provider-catalog 与描述符同源');
  eq([...CLOUD_ACCOUNT_PROVIDERS].sort(), [...ids].sort(), 'B1-3 账号模型与描述符同源');
  ok(descriptorOf('haier') === null, 'B1-4 未适配登记 ≠ 适配');
  ok(PROVIDER_DESCRIPTORS.every((d) => d.credentialFields.length > 0), 'B1-5 每家至少一个凭据字段');

  // B2 凭据字段：小米两枚、美的/涂鸦/HA 各一枚
  eq(missingCredentialFields('miot', {}), ['serviceToken', 'ssecurity'], 'B2-1 小米缺两枚');
  eq(missingCredentialFields('miot', { service_token: 'a', ssecurity: 'b' }), [], 'B2-2 小米两枚齐');
  eq(missingCredentialFields('midea', {}), ['访问令牌'], 'B2-3 美的缺访问令牌');
  eq(missingCredentialFields('tuya', { access_secret: 's' }), [], 'B2-4 涂鸦凭据齐');
  ok(credentialKeyFor('a1').endsWith('.credential'), 'B2-5 多字段凭据键后缀', credentialKeyFor('a1'));

  // B3 非密配置：只收描述符声明的字段；美的/小米无配置
  eq(sanitizeAccountConfig('midea', { foo: 'bar' }), {}, 'B3-1 美的忽略未知配置');
  eq(sanitizeAccountConfig('miot', { foo: 'bar' }), {}, 'B3-2 小米忽略未知配置');
  eq(sanitizeAccountConfig('tuya', { access_id: 'x' }), { region: 'cn', access_id: 'x' }, 'B3-3 涂鸦补默认区域');
  eq(accountConfigProblem({ provider: 'midea', config: {} }), null, 'B3-4 美的不要求配置');
  ok((accountConfigProblem({ provider: 'tuya', config: { region: 'cn' } }) ?? '').includes('Access ID'), 'B3-5 涂鸦缺 Access ID 如实说');
  ok((accountConfigProblem({ provider: 'homeassistant', config: { base_url: 'ftp://x' } }) ?? '').includes('http'), 'B3-6 HA 非 http(s) 如实拒');

  // B4 账号写入：美的/小米可建；未知厂商/缺配置拒
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE wa_device_cloud_accounts (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_id TEXT NOT NULL, label TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, last_sync_at TEXT,
    last_sync_error TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  )`);
  d.exec('CREATE UNIQUE INDEX idx_pid ON wa_device_cloud_accounts(provider_id)');
  const midea = createCloudAccount(d as never, { provider: 'midea', label: '' });
  ok(midea.ok, 'B4-1 美的账号可建');
  if (midea.ok) {
    eq(midea.account.label, '美的云', 'B4-2 美的默认名');
    ok(midea.account.providerId.startsWith('midea@'), 'B4-3 美的账号级 providerId', midea.account.providerId);
    eq(providerIdFor('midea', 'x'), 'midea@x', 'B4-4 providerIdFor 唯一拼法');
  }
  const miot = createCloudAccount(d as never, { provider: 'miot', label: '客厅小米' });
  ok(miot.ok, 'B4-5 小米账号可建');
  const tuyaBad = createCloudAccount(d as never, { provider: 'tuya', config: { region: 'cn' } });
  ok(!tuyaBad.ok, 'B4-6 涂鸦缺 Access ID 拒建');
  const unknown = createCloudAccount(d as never, { provider: 'haier' as never, config: {} });
  ok(!unknown.ok, 'B4-7 未适配厂商拒建');
  eq(listCloudAccounts(d as never).length, 2, 'B4-8 只落两行有效账号');

  // B4b 旧全局键迁移：裸 provider id、幂等、空凭据不迁
  const d2 = new DatabaseSync(':memory:');
  d2.exec(`CREATE TABLE wa_device_cloud_accounts (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_id TEXT NOT NULL, label TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1, last_sync_at TEXT,
    last_sync_error TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  )`);
  d2.exec('CREATE UNIQUE INDEX idx_pid2 ON wa_device_cloud_accounts(provider_id)');
  const written: Record<string, string> = {};
  const writeFn = (_db: unknown, k: string, v: string) => { written[k] = v; return { ok: true }; };
  const none = ensureLegacyCredentialAccount(d2 as never, { id: 'legacy-midea', provider: 'midea', label: 'x', credentials: {} }, writeFn);
  eq(none.account, null, 'B4b-1 空凭据不迁');
  const m1 = ensureLegacyCredentialAccount(d2 as never, { id: 'legacy-midea', provider: 'midea', label: 'x', credentials: { access_token: 'tok' } }, writeFn);
  ok(m1.created && m1.account?.providerId === 'midea', 'B4b-2 迁移成裸 provider id', String(m1.account?.providerId));
  ok((written[credentialKeyFor('legacy-midea')] ?? '').includes('tok'), 'B4b-3 凭据写进多字段键');
  const m2 = ensureLegacyCredentialAccount(d2 as never, { id: 'legacy-midea', provider: 'midea', label: 'x', credentials: { access_token: 'tok' } }, writeFn);
  ok(!m2.created, 'B4b-4 迁移幂等');
  eq(listCloudAccounts(d2 as never).length, 1, 'B4b-5 只落一行');

  // B5 生产接线：UI 不再写死两家；IPC 回传描述符；凭据走多字段键
  const page = fs.readFileSync(path.join(root, A, 'renderer/src/pages/DevicesPage.tsx'), 'utf-8');
  ok(!page.includes('CLOUD_ACCOUNT_PROVIDER_NAME'), 'B5-1 旧厂商名表已移除');
  ok(page.includes('CloudConfigBlock'), 'B5-2 设备页接入描述符组件');
  const block = fs.readFileSync(path.join(root, A, 'renderer/src/components/devices/CloudAccountsBlock.tsx'), 'utf-8');
  ok(block.includes('credentialFields') && block.includes('configFields'), 'B5-3 表单由描述符字段派生');
  ok(block.includes('需真账号验证'), 'B5-4 未联调厂商如实标注');
  const ipc = fs.readFileSync(path.join(root, A, 'src/main/ipc/devices.ipc.ts'), 'utf-8');
  ok(ipc.includes('providers: PROVIDER_DESCRIPTORS'), 'B5-5 IPC 回传厂商描述符');
  ok(ipc.includes('credentialKeyFor'), 'B5-6 IPC 使用多字段凭据键');
  const accountsSrc = fs.readFileSync(path.join(root, A, 'src/main/core/device-cloud-accounts.ts'), 'utf-8');
  ok(!accountsSrc.includes("CLOUD_ACCOUNT_PROVIDERS = ['tuya'"), 'B5-7 账号厂商名表已派生');
  const catalogSrc = fs.readFileSync(path.join(root, A, 'src/main/core/providers/provider-catalog.ts'), 'utf-8');
  ok(!catalogSrc.includes("SUPPORTED_PROVIDER_IDS = ['tuya'"), 'B5-8 catalog 厂商名表已派生');
}

function mkNode(id: string, role: 'primary' | 'worker' | 'observer', weight: number, categories: string[] = ['code'], status: Record<string, unknown> = {}): AnsNode {
  return {
    node_id: id,
    name: id,
    api_key_prefix: 'k',
    resource_group: 'rg',
    platform: 'darwin',
    role,
    weight,
    participate: true,
    capabilities: [],
    card: { categories, intents: [], device_classes: [] },
    status: { machine_limit: 2, running_tasks: 0, free_slots: 2, cpu_usage_percent: 10, free_mem: 6, total_mem: 8, ...status },
    enrolled_at: new Date().toISOString(),
    last_seen_at: new Date().toISOString(),
  };
}

function mkDispatch(id: string, target: string, status: NodeDispatchRecord['status'], durationMs: number | null): NodeDispatchRecord {
  return {
    requestId: id, category: 'code', targetNodeId: target, requestPayload: null, selection: null,
    dispatchedAt: new Date().toISOString(), resultAt: status === 'pending' ? null : new Date().toISOString(),
    status, result: null, durationMs, question: null, answer: null, questionStatus: null, progress: null,
  };
}

function sectionC(): void {
  console.log('\n【C】队：项目级组队计划 / 实绩');

  const req = { categories: ['code'] as never[], intents: [], deviceClasses: [], confidence: 0.6, source: 'rule' as const };
  const nodes = [mkNode('n-a', 'primary', 5), mkNode('n-b', 'worker', 3), mkNode('n-c', 'observer', 5)];
  const tasks = [{ id: 't1', title: '写一个登录页', requirements: req }];
  const plan = buildTeamPlan({ nodes, tasks, localNodeId: 'n-a', requesterRole: 'primary', dispatches: [], nowMs: Date.now() });

  eq(plan.assignments.length, 1, 'C1-1 一个任务一条分配');
  ok(['n-a', 'n-b'].includes(plan.assignments[0]?.nodeId ?? ''), 'C1-2 分配落在可派节点', plan.assignments[0]?.nodeId);
  ok(plan.assignments[0]?.taskTitle === '写一个登录页', 'C1-3 任务标题随计划上屏');
  ok((plan.assignments[0]?.alternatives.length ?? 0) >= 1, 'C1-4 备选不空');
  ok(!plan.assignments.some((a) => a.nodeId === 'n-c'), 'C1-5 观察者不入选');
  ok(plan.assignments[0]!.score > 0 && plan.assignments[0]!.score <= 1, 'C1-6 分数在 0..1');

  // C2 不可派：类目全不命中 ⇒ 未分配且给原因，不硬凑
  const noFit = buildTeamPlan({
    nodes: [mkNode('n-code', 'worker', 5, ['code'])],
    tasks: [{ id: 't2', title: '写文档', requirements: { ...req, categories: ['text'] as never[] } }],
    localNodeId: 'n-code', requesterRole: 'worker', dispatches: [], nowMs: Date.now(),
  });
  eq(noFit.assignments.length, 0, 'C2-1 无匹配不硬派');
  eq(noFit.unassigned.length, 1, 'C2-2 未分配有账');
  ok((noFit.unassigned[0]?.reason ?? '').length > 0, 'C2-3 未分配有原因');

  // C3 角色/权重：权重 0 ⇒ 建议观察者；权重建议永不 0
  const zero = buildTeamPlan({
    nodes: [mkNode('n-zero', 'worker', 0)],
    tasks: tasks, localNodeId: 'n-zero', requesterRole: 'worker', dispatches: [], nowMs: Date.now(),
  });
  ok(zero.roleChanges.some((c) => c.nodeId === 'n-zero' && c.to === 'observer'), 'C3-1 权重 0 建议观察者');
  ok(zero.weightChanges.every((c) => c.to >= 1 && c.to <= 10), 'C3-2 权重建议夹在 1..10');
  ok(zero.assignments.length === 0, 'C3-3 权重 0 不参与分配');

  // C4 权限：worker 只能改自己
  const workerView = buildTeamPlan({ nodes, tasks, localNodeId: 'n-b', requesterRole: 'worker', dispatches: [], nowMs: Date.now() });
  ok(workerView.roleChanges.every((c) => c.nodeId === 'n-b' ? c.applicable : !c.applicable), 'C4-1 worker：自己可采纳、他机不可');
  ok(workerView.warnings.some((w) => w.includes('工作节点')), 'C4-2 worker 有权限提示');

  // C5 实绩：<3 样本不报成功率；≥3 才算；按节点分桶
  const dispatches: NodeDispatchRecord[] = [
    mkDispatch('r1', 'n-a', 'done', 1000),
    mkDispatch('r2', 'n-a', 'error', 3000),
    mkDispatch('r3', 'n-b', 'done', 2000),
    mkDispatch('r4', 'n-b', 'pending', null),
  ];
  const imp = teamPlanImpact(dispatches, { adoptions: 2 });
  eq(imp.total, 4, 'C5-1 总单数');
  const impSmall = teamPlanImpact([mkDispatch('s1', 'x', 'done', 1), mkDispatch('s2', 'x', 'error', 1), mkDispatch('s3', 'x', 'pending', null)]);
  eq(impSmall.successRate, null, 'C5-2 收口样本 <3 不报成功率');
  eq(imp.successRate, 0.6667, 'C5-2b 三单收口算成功率');
  eq(imp.byNode.length, 2, 'C5-3 按节点分桶');
  eq(imp.adoptions, 2, 'C5-4 采纳次数');
  ok(imp.avgDurationMs === 2000, 'C5-5 平均耗时只算有耗时的收口单', String(imp.avgDurationMs));
  const imp3 = teamPlanImpact([mkDispatch('a', 'x', 'done', 1), mkDispatch('b', 'x', 'done', 1), mkDispatch('c', 'x', 'error', 1)]);
  ok(imp3.successRate != null && Math.abs(imp3.successRate - 0.6667) < 0.001, 'C5-6 三单样本算成功率', String(imp3.successRate));

  // C6 生产接线：IPC 三出口 + 两处面板 + 采纳只改角色/权重
  const ipc = fs.readFileSync(path.join(root, A, 'src/main/ipc/nodes.ipc.ts'), 'utf-8');
  ok(ipc.includes("'nodes:teamPlan'") && ipc.includes("'nodes:teamApply'") && ipc.includes("'nodes:teamImpact'"), 'C6-1 IPC 三出口在册');
  ok(!/teamApply[\s\S]{0,400}dispatchNodeRequest/.test(ipc), 'C6-2 采纳不自动派发（不在 apply 块里调 dispatch）');
  const peers = fs.readFileSync(path.join(root, A, 'renderer/src/pages/PeersPage.tsx'), 'utf-8');
  const proj = fs.readFileSync(path.join(root, A, 'renderer/src/pages/ProjectDetailPage.tsx'), 'utf-8');
  ok(peers.includes('TeamPlanPanel') && proj.includes('TeamPlanPanel'), 'C6-3 协同页与项目页都挂载');
  const panel = fs.readFileSync(path.join(root, A, 'renderer/src/components/team/TeamPlanPanel.tsx'), 'utf-8');
  ok(panel.includes('nodesApi.teamApply') && panel.includes('采纳建议'), 'C6-4 面板真调采纳口');
  ok(panel.includes('样本不足') && panel.includes('需主节点'), 'C6-5 数据不足/权限不足如实说');
}

async function main(): Promise<void> {
  await sectionA();
  sectionB();
  sectionC();

  checkBuildPins(ok, { distDir: path.join(root, A, 'dist') });
  {
    const self = path.basename(__filename).replace(/\.ts$/, '').replace(/^rr_/, '');
    const src = fs.readFileSync(path.join(root, A, 'src/main/core/agent-executor.ts'), 'utf-8');
    const tag = /build:\s*'(zx_\d{8}(?:_\d+)?)'/.exec(src)?.[1] ?? '';
    ok(buildNotOlderThan(tag, self), 'build 不早于本套件轮次', `${tag} vs ${self}`);
    ok(fs.existsSync(path.join(root, 'plans/improve', `${self}.md`)), '本轮方案文件在场');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

void main();

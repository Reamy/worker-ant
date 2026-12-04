/**
 * zx_20261201_1 受控回归 —— **一身多端（S1–S7）**。
 *
 * 一文件钉全案：形制与在场（S1）、感官上行（S2-a/S2-b）、表达回路（S3）、异步任务与配额（S4）、
 *   手机壳（S5）、跨端协同（S6）、现实编译器收口（S7）。
 *
 * 纪律（承本仓 rr 惯例）：
 *   · **零网络 / 零 electron**：门用 `handleInboundRequest`（纯处置函数）直跑；库用 `node:sqlite` 自建最小 DDL；
 *     感知落盘用**内存 fs**，不真写盘；时钟一律注入。
 *   · 断言只做「取值相等 / 包含 / 源码锚点」，不抄分数幻数。
 *   · 每条都写清"加一格词表/少一处接线就会红在哪"。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

import {
  END_FEEDBACK_STATES,
  END_HAPTIC_PATTERN,
  TERMINAL_KINDS,
  END_CHANNELS,
  hapticForState,
  hapticDurationMs,
  feedbackStateOf,
  normalizeTerminalKind,
  normalizeEndChannels,
} from '@worker-ant/shared-types';

import {
  approveTerminal,
  buildPairNotice,
  createBatchPairRequests,
  createPairRequest,
  createPairRequestGuarded,
  defaultCapabilitiesForTerminal,
  listPendingTerminals,
  terminalKindOf,
  verifyTerminal,
} from '../apps/worker-ant-desktop/src/main/core/external-terminals.js';
import {
  channelsForKind,
  defaultCapsForKind,
  describeEndKind,
  describedKinds,
  offeredEndKinds,
} from '../apps/worker-ant-desktop/src/main/core/terminal-kind.js';
import {
  buildAgentCard,
  handleInboundRequest,
  INBOUND_APPROVALS_PATH,
  INBOUND_DELIVERABLES_PATH,
  INBOUND_SENSE_PATH,
  INBOUND_TASK_CANCEL_PATH,
  INBOUND_TASKS_PATH,
} from '../apps/worker-ant-desktop/src/main/core/inbound-gate.js';
import {
  SENSE_CAPABILITY,
  SENSE_DEFAULT_LIMITS,
  createSensePort,
  framesPerMinForKind,
  type SenseAuditEntry,
  type SenseFs,
} from '../apps/worker-ant-desktop/src/main/core/sense-ingest.js';
import {
  ASYNC_INFLIGHT_LIMITS,
  createAsyncTaskPort,
  inflightLimitForKind,
  type AsyncTaskAuditEntry,
  type AsyncTaskPort,
  type AsyncTaskStore,
  type AsyncTaskView,
} from '../apps/worker-ant-desktop/src/main/core/async-tasks.js';
// zx_20261201_1 §19 A 批：生产存储（真落 `wa_tasks`）——用 node:sqlite 内存库直跑真实现。
import {
  asyncStateOf,
  asyncTaskTitle,
  createAsyncTaskStore,
  type AsyncTaskStoreDb,
} from '../apps/worker-ant-desktop/src/main/core/async-task-store.js';
// zx_20261201_1 §19 D 批（S7）：`task.*` 意图经能力端口走任务面——直跑生产 `createExternalCapabilityPort`。
import { createExternalCapabilityPort } from '../apps/worker-ant-desktop/src/main/core/external-calls.js';
import { LICENSE_SETTING_KEYS } from '../apps/worker-ant-desktop/src/main/core/license.js';
// zx_20261201_1 §19 F 批（S5）：手机端只读面（审批/成果）——真库跑真实现。
import { createMobileDataPort } from '../apps/worker-ant-desktop/src/main/core/mobile-data.js';
// zx_20261201_1 §19 E 批（S6）：完成回执的在场投递——判据 + 口播组合，纯函数直跑。
import { deliverReceipt, endsFromTerminalRows } from '../apps/worker-ant-desktop/src/main/core/presence-deliver.js';
import {
  PWA_ACTIONS,
  PWA_ACTION_LABEL,
  PWA_ASSETS,
  isPwaPath,
  offlineView,
  resolvePwaAsset,
} from '../apps/worker-ant-desktop/src/main/core/pwa-shell.js';
import {
  PRESENCE_ONLINE_SEC,
  feedbackFor,
  replayThread,
  routePresence,
  threadSpansEnds,
  type ThreadEvent,
} from '../apps/worker-ant-desktop/src/main/core/presence-router.js';
import {
  SHAPE_EAR_MAX_CHARS,
  canExecute,
  compileDeliverable,
  shapeAll,
  shapeFor,
  stripPaths,
} from '../apps/worker-ant-desktop/src/main/core/deliverable-shape.js';
import { TTS_DEFAULT_LIMITS, planSpeech, speak } from '../apps/worker-ant-desktop/src/main/core/tts-out.js';
// zx_20261201_1 §19 C 批（S3 口播）：系统 TTS 合成器——假子进程测真分支（不真出声）。
import { createSystemSynth, type SynthChild } from '../apps/worker-ant-desktop/src/main/core/tts-synth.js';
import {
  TASK_INTENTS,
  TASK_START_INTENT,
  TASK_CANCEL_INTENT,
  TASK_STATUS_INTENT,
  taskIntentRequiresApproval,
  validateTaskIntent,
} from '../apps/worker-ant-desktop/src/main/core/intent-protocol.js';
import { stripKeepingLines } from './lib/rr-pins.js';

const ROOT = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  PASS ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
const eq = (actual: unknown, expect: unknown, label: string): void =>
  ok(JSON.stringify(actual) === JSON.stringify(expect), label, `${JSON.stringify(actual)} vs ${JSON.stringify(expect)}`);

function readCode(rel: string): string {
  return stripKeepingLines(fs.readFileSync(path.join(ROOT, rel), 'utf-8')).join('\n');
}
const SRC = {
  gate: readCode('apps/worker-ant-desktop/src/main/core/inbound-gate.ts'),
  terminals: readCode('apps/worker-ant-desktop/src/main/core/external-terminals.ts'),
  index: readCode('apps/worker-ant-desktop/src/main/index.ts'),
  heartbeat: readCode('apps/worker-ant-desktop/src/main/core/node-heartbeat.ts'),
  sharedTerminals: readCode('packages/shared-types/src/terminals.ts'),
  calls: readCode('apps/worker-ant-desktop/src/main/core/external-calls.ts'),
};

// ══════════════════════════════════════════════════════════════════════════════
// 最小 DDL（形状照抄生产 `database.ts`；只为让真实现跑起来，不复制业务）
// ══════════════════════════════════════════════════════════════════════════════
function makeDb(opts: { withKind?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const withKind = opts.withKind !== false;
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.exec(`CREATE TABLE wa_external_terminals (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    pair_code TEXT NOT NULL, key_prefix TEXT, secret_hash TEXT,
    capabilities_json TEXT NOT NULL DEFAULT '[]', last_remote_addr TEXT, last_seen_at TEXT,
    created_at TEXT DEFAULT (datetime('now')), approved_at TEXT, revoked_at TEXT, delivered_at TEXT,
    grant_expires_at TEXT, scope_json TEXT NOT NULL DEFAULT '{}', rate_json TEXT NOT NULL DEFAULT '{}',
    linkage_allowed INTEGER NOT NULL DEFAULT 1, source TEXT DEFAULT 'remote', card_intents_json TEXT DEFAULT '[]'
    ${withKind ? ", kind TEXT DEFAULT 'other', channels_json TEXT DEFAULT '[]', owner_id TEXT DEFAULT 'local'" : ''}
  )`);
  // 试用中 ⇒ tier=team（容量 20），与真机"14 天团队版试用"同一条路。
  db.prepare('INSERT INTO wa_settings (key,value) VALUES (?,?)').run('license.trial_started_at', new Date().toISOString());
  return db;
}

// 内存 fs（感知落盘用）：记录每次写入的路径，便于断言"没写到 attachments"。
function makeFs(): { fs: SenseFs; files: Map<string, { size: number; mtimeMs: number }>; writes: string[] } {
  const files = new Map<string, { size: number; mtimeMs: number }>();
  const dirs = new Set<string>();
  const writes: string[] = [];
  let tick = 1_000;
  return {
    files,
    writes,
    fs: {
      mkdir: (dir) => { dirs.add(dir); },
      writeFile: (file, data) => {
        const size = Buffer.byteLength(typeof data === 'string' ? data : '');
        files.set(file, { size, mtimeMs: tick++ });
        writes.push(file);
        const dir = file.slice(0, file.lastIndexOf('/'));
        dirs.add(dir);
      },
      list: (dir) => {
        // 直接子项（目录名与文件名各占一项）——`cleanup` 先列根下的**日期目录**，再列目录里的文件。
        const names = new Set<string>();
        for (const d of dirs) {
          if (d === dir) continue;
          if (d.startsWith(`${dir}/`)) names.add(d.slice(dir.length + 1).split('/')[0]!);
        }
        for (const f of files.keys()) {
          if (f.startsWith(`${dir}/`)) names.add(f.slice(dir.length + 1).split('/')[0]!);
        }
        return [...names];
      },
      stat: (file) => files.get(file) ?? null,
      remove: (file) => { files.delete(file); },
    },
  };
}

// ══════════════════════════════════════════════════════════════════════════════
// S1 · 端与形制（F1 · F2 · O1 · O5）
// ══════════════════════════════════════════════════════════════════════════════
function sectionS1(): void {
  console.log('\n【S1】端与形制（词表 / 默认收窄 / 批量签发 / 在场 / 档位）');

  eq([...TERMINAL_KINDS], ['glasses', 'earbuds', 'ring', 'phone', 'speaker', 'wall', 'other'],
    'S1-1 形制词表七格（方案 §7 F1）');
  eq([...END_CHANNELS], ['sight', 'voice', 'display', 'haptic', 'motion'],
    'S1-2 通道词表五格，且**没有** reason/model 这类"端侧推理"通道');

  // ① 词表只有一处：门牌自述 ⊂ 词表，且面板/门牌/配对三处同源。
  eq(offeredEndKinds(), [...TERMINAL_KINDS], 'S1-3 门牌 `end_kinds` 直接取自词表（不手抄）');
  eq(describedKinds().map((k) => k.id), [...TERMINAL_KINDS], 'S1-4 面板下拉与门牌同序同源');
  ok(!/'glasses'/.test(SRC.gate), 'S1-5 门模块里**没有**形制字面量（加一格词表不用改门）', `found=${/'glasses'/.test(SRC.gate)}`);
  {
    const card = buildAgentCard('本机', '0.10.2', null, []);
    eq(card.end_kinds, [...TERMINAL_KINDS], 'S1-6 门牌实际载荷带 `end_kinds`（七格）');
    ok(!JSON.stringify(card).includes('terminal'), 'S1-7 门牌**不列实例**（没有已配对端的任何痕迹）');
  }

  // ② 存量零收紧：无 kind 列的老库/老夹具照旧工作，读口归一 other。
  {
    const old = makeDb({ withKind: false });
    const r = createPairRequest(old, '老端', undefined, {});
    eq(r.kind, 'other', 'S1-8 老库（无 kind 列）建申请 ⇒ 形制归一 `other`');
    eq(terminalKindOf(old, r.pairingId), 'other', 'S1-9 读口对缺列兜底 `other`（不抛）');
    eq(defaultCapabilitiesForTerminal(old, r.pairingId), ['intent_control'],
      'S1-10 老端默认能力＝今天的全局缺省（存量逐字不变）');
    eq(listPendingTerminals(old).length, 1, 'S1-11 未批准 ⇒ 只出现在「待审批」，不算已接入');
  }

  // ③ 默认权限按形制收窄。
  ok(!defaultCapsForKind('glasses').includes('device_control'), 'S1-12 `glasses` 默认**不含** `device_control`');
  eq(defaultCapsForKind('ring'), ['intent_control'], 'S1-13 `ring` 默认只含 `intent_control`');
  eq(defaultCapsForKind('other'), ['intent_control'], 'S1-14 `other`＝全局缺省（不收紧、不放宽）');
  ok(defaultCapsForKind('phone').includes('task_request'), 'S1-15 `phone` 有屏 ⇒ 默认可交任务');
  ok(!defaultCapsForKind('ring').includes('task_request'), 'S1-16 `ring` 只有一两个键 ⇒ 默认不可交任务');
  eq(channelsForKind('glasses'), ['sight', 'voice', 'display'], 'S1-17 `glasses` 默认通道三路');
  eq(channelsForKind('other'), [], 'S1-18 `other` 不替它编通道');
  eq(normalizeEndChannels(['voice', 'bogus'], 'phone'), ['voice'], 'S1-19 端自报通道：表外值丢弃、以自报为准');
  eq(normalizeEndChannels([], 'ring'), ['voice', 'haptic', 'motion'], 'S1-20 端没报通道 ⇒ 回落形制缺省');
  ok(describeEndKind('glasses').includes('看得见'), 'S1-21 形制人话摘要含通道（面板/通知可直接用）');

  // ④ 批量签发：N 条 pending、N 个不同 id/短码；批准后 N 个**不同** secret_hash（反证"一把钥匙"）。
  {
    const db = makeDb();
    const batch = createBatchPairRequests(db, [
      { name: '眼镜', kind: 'glasses' },
      { name: '耳机', kind: 'earbuds' },
      { name: '戒指', kind: 'ring' },
    ], { owner: 'me' });
    ok(batch.ok, 'S1-22 批量签发成功', JSON.stringify(batch).slice(0, 120));
    if (batch.ok) {
      eq(batch.ends.length, 3, 'S1-23 一次签发 ⇒ 3 条待批');
      eq(new Set(batch.ends.map((e) => e.pairingId)).size, 3, 'S1-24 3 个不同 `pairing_id`');
      eq(new Set(batch.ends.map((e) => e.pairCode)).size, 3, 'S1-25 3 个不同核对码');
      eq(batch.ends.map((e) => e.kind), ['glasses', 'earbuds', 'ring'], 'S1-26 各端形制各记各的');
      eq(listPendingTerminals(db).length, 3, 'S1-27 库中确有 3 条 pending 行');
      for (const e of batch.ends) {
        const a = approveTerminal(db, e.pairingId, defaultCapabilitiesForTerminal(db, e.pairingId));
        ok(a.ok, `S1-28 逐条批准（${e.name}）`, JSON.stringify(a));
      }
      const rows = db.prepare("SELECT secret_hash FROM wa_external_terminals WHERE status='approved'").all() as Array<{ secret_hash?: string }>;
      eq(rows.length, 3, 'S1-29 批准后 3 条 approved 行');
      eq(new Set(rows.map((r) => String(r.secret_hash ?? ''))).size, 3,
        'S1-30 ★反证：3 个 secret_hash 各不相同（批量≠共享一把钥匙）');
      ok(rows.every((r) => (r.secret_hash ?? '').length === 64), 'S1-31 存的是 hash（64 hex），不是明文');
    }
    const tooMany = createBatchPairRequests(db, Array.from({ length: 20 }, (_, i) => ({ name: `端${i}` })));
    ok(!tooMany.ok && tooMany.reason === 'too_many_ends', 'S1-32 荒诞入参如实拒（不一次刷满待批）');
    const empty = createBatchPairRequests(db, []);
    ok(!empty.ok && empty.reason === 'no_ends', 'S1-33 空批如实拒');
  }

  // ⑤ 配对申请：形制随申请落库；通知文案带上形制。
  {
    const db = makeDb();
    const guarded = createPairRequestGuarded(db, '门口的手机', '192.168.1.9', { kind: 'phone', channels: ['display'] });
    ok(guarded.ok, 'S1-34 单端申请成功');
    if (guarded.ok) {
      eq(guarded.kind, 'phone', 'S1-35 形制随申请落地');
      const notice = buildPairNotice({ name: '门口的手机', pairCode: guarded.pairCode, kind: guarded.kind, channels: ['display'] });
      ok(notice.includes('形制：') && notice.includes('手机'), 'S1-36 IM 通知写明形制（核对的一部分）');
    }
    const bogus = createPairRequest(db, '来路不明', undefined, { kind: 'toaster' });
    eq(bogus.kind, 'other', 'S1-37 表外形制 ⇒ `other`（不猜"大概是个手机"）');
  }

  // ⑥ 档位不破：容量上限与最低可用档仍由既有真源说了算。
  {
    const lim = readCode('apps/worker-ant-desktop/src/main/core/feature-limits.ts');
    ok(/maxExternalTerminals/.test(lim), 'S1-38 端数上限仍由 `feature-limits.ts` 独占（1/3/20）');
    const cap = readCode('apps/worker-ant-desktop/src/main/core/tier-capacity.ts');
    ok(/CAPACITY_MIN_TIER/.test(cap) && /ExternalTerminals/.test(cap), 'S1-39 最低可用档仍由 `CAPACITY_MIN_TIER` 决定');
    // 社区档下**第二台**批准被如实拒（存量行为不变，且拒绝理由是 capacity: 前缀）。
    const db = makeDb();
    db.prepare('DELETE FROM wa_settings').run();
    const r1 = createPairRequest(db, '社区端一', undefined, {});
    const r2 = createPairRequest(db, '社区端二', undefined, {});
    const a1 = approveTerminal(db, r1.pairingId, ['intent_control']);
    ok(a1.ok, 'S1-40 社区档仍可接入 1 台（存量不收紧）', JSON.stringify(a1));
    const a2 = approveTerminal(db, r2.pairingId, ['intent_control']);
    ok(!a2.ok && a2.reason.startsWith('capacity:'), 'S1-40b 未解锁档位 ⇒ 超容量如实拒（`capacity:` 前缀）', !a2.ok ? a2.reason : 'ok');
  }

  // ⑦ 「在场」类目：两侧信号都在才算；缺一不自称。
  {
    const nodes = readCode('packages/shared-types/src/nodes.ts');
    ok(/presence/.test(nodes) && /NODE_CARD_DISPATCH_CATEGORIES/.test(nodes),
      'S1-41 能力卡词表加 `presence`，且"可派活"另有一张派生表');
    ok(/countApprovedTerminals/.test(SRC.heartbeat) && /isInboundRunning/.test(SRC.heartbeat),
      'S1-42 心跳取"已批准端数 + 门是否开着"两个事实（判据在 node-card 一处）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// 门用桩（只验路由接线；认证跳按真形状返回）
// ══════════════════════════════════════════════════════════════════════════════
const stubPairing = {
  requestPair: (name: string, _addr?: string, opts?: { kind?: unknown }) => ({
    ok: true as const, pairingId: 'pair-1', pairCode: '123456', kind: normalizeTerminalKind(opts?.kind),
  }),
  pairStatus: () => ({ state: 'pending' }),
  verify: (_k: string, _s: string) => ({ ok: true as const, terminal: { terminalId: 't1', capabilities: ['intent_control', 'task_request', SENSE_CAPABILITY] } }),
} as unknown as import('../apps/worker-ant-desktop/src/main/core/external-terminals.js').PairingPort;

const stubDenyPairing = {
  requestPair: () => ({ ok: false as const, reason: 'too_many_pending' }),
  pairStatus: () => ({ state: 'pending' }),
  verify: (_k: string, _s: string) => ({ ok: true as const, terminal: { terminalId: 't2', capabilities: ['intent_control'] } }),
} as unknown as import('../apps/worker-ant-desktop/src/main/core/external-terminals.js').PairingPort;

const baseDeps = {
  nodeName: () => '本机',
  agentVersion: '0.10.2',
  cardUrl: null,
  listDevices: () => [],
};

// ══════════════════════════════════════════════════════════════════════════════
// S2 · 感官上行（F3 音频 · F4 按需之眼）
// ══════════════════════════════════════════════════════════════════════════════
async function sectionS2(): Promise<void> {
  console.log('\n【S2】感官上行（预算 / 落盘 / 保留期 / 默认关）');

  eq(SENSE_DEFAULT_LIMITS.maxFramesPerMin, { glasses: 6, phone: 2 }, 'S2-1 帧预算默认：眼镜 6 / 手机 2');
  eq(SENSE_DEFAULT_LIMITS.maxAudioSecPerMin, 60, 'S2-2 音频预算默认 60 秒/分钟');
  eq(SENSE_DEFAULT_LIMITS.maxBytesPerEndDay, 200 * 1024 * 1024, 'S2-3 日字节预算默认 200MB');
  eq(SENSE_DEFAULT_LIMITS.retentionHours, 24, 'S2-4 保留期默认 24h');
  eq([SENSE_DEFAULT_LIMITS.minFramesPerLook, SENSE_DEFAULT_LIMITS.maxFramesPerLook], [1, 3], 'S2-5 一次按需 1–3 帧');
  eq([SENSE_DEFAULT_LIMITS.maxFramePx, SENSE_DEFAULT_LIMITS.maxFrameBytes], [1280, 500 * 1024], 'S2-6 单帧 ≤1280px / ≤500KB');
  eq(framesPerMinForKind('earbuds'), 0, 'S2-7 没有视觉通道的形制 ⇒ 帧预算 0（不默许收帧）');

  const audits: SenseAuditEntry[] = [];
  const mem = makeFs();
  const NOW = new Date('2026-12-01T03:00:00.000Z');
  const port = createSensePort({
    root: '/data/sense',
    fs: mem.fs,
    audit: (e) => audits.push(e),
    kindOf: (id) => (id === 'g1' ? 'glasses' : id === 'p1' ? 'phone' : 'other'),
    now: () => NOW,
    transcribe: (input) => (input.data.includes('听不清') ? null : `转写：${input.data}`),
  });
  const caps = [SENSE_CAPABILITY];

  // ① 默认关：没这项能力 ⇒ 403 且留痕。
  {
    const r = await port.ingest('g1', ['intent_control'], { channel: 'audio', seconds: 3, data: '你好' });
    eq(r.status, 403, 'S2-8 未授 `sense_uplink` ⇒ 403');
    eq((r.body as { error?: string }).error, 'capability_not_granted', 'S2-9 拒因 `capability_not_granted`');
    ok(audits.some((a) => a.result === 'denied' && a.reason === 'capability_not_granted'), 'S2-10 ★被拒也留痕（拒绝≠静默）');
    ok(mem.writes.length === 0, 'S2-11 被拒 ⇒ 一个字节都不落盘');
  }

  // ② 音频：落 `data/sense/<UTC日期>/`，转写失败如实。
  {
    const r = await port.ingest('g1', caps, { channel: 'audio', seconds: 3, data: '帮我把灯关了' });
    eq(r.status, 200, 'S2-12 授了能力 ⇒ 音频收下');
    ok(mem.writes[0]?.startsWith('/data/sense/2026-12-01/'), 'S2-13 落 `data/sense/<UTC日期>/`', mem.writes[0]);
    ok(!mem.writes.some((w) => w.includes('attachments')), 'S2-14 ★不写 `data/attachments/`（被采用才复制）');
    eq((r.body as { text?: string }).text, '转写：帮我把灯关了', 'S2-15 收一条 → 转写 → 进上下文');
    const bad = await port.ingest('g1', caps, { channel: 'audio', seconds: 3, data: '听不清' });
    eq(bad.status, 502, 'S2-16 转写失败 ⇒ 502');
    eq((bad.body as { error?: string }).error, 'transcribe_failed', 'S2-17 ★如实 `transcribe_failed`（不假装"语音没内容"）');
  }

  // ③ 预算：超采样 ⇒ 429 且不落盘。
  {
    const before = mem.writes.length;
    const r = await port.ingest('g1', caps, { channel: 'audio', seconds: 90, data: 'x' });
    eq(r.status, 429, 'S2-18 超音频预算 ⇒ 429');
    eq((r.body as { error?: string }).error, 'over_budget', 'S2-19 拒因 `over_budget`');
    eq(mem.writes.length, before, 'S2-20 ★超预算不落件（不产生幽灵件）');
  }

  // ④ 帧：一次 ≤3；命名不覆盖。
  {
    const denied = await port.ingest('e1', caps, { channel: 'frame', data: 'IMG' });
    eq(denied.status, 403, 'S2-21 耳机没有视觉通道 ⇒ 403 `channel_not_available`');
    const r = await port.look('g1', caps, { seconds: 30, frames: 9 });
    eq(r.status, 200, 'S2-22 `look({seconds:30})` 有回包');
    const body = r.body as { frames?: number; files?: string[] };
    ok((body.frames ?? 0) >= 1 && (body.frames ?? 0) <= 3, 'S2-23 ★只落 1–3 帧（数量上限可机检）', String(body.frames));
    eq(body.files?.length, body.frames, 'S2-24 文件数与帧数一致');
    const again = await port.look('g1', caps, { frames: 1 });
    const files2 = (again.body as { files?: string[] }).files ?? [];
    ok(!files2.some((f) => (body.files ?? []).includes(f)), 'S2-25 ★同名不覆盖（重复抓帧各落各的文件）');
    const tooBig = await port.ingest('g1', caps, { channel: 'frame', px: 4000, data: 'IMG' });
    eq(tooBig.status, 413, 'S2-26 超 1280px ⇒ 413');
  }

  // ⑤ 保留期清理：只清自己的根。
  {
    const old = makeFs();
    const p2 = createSensePort({
      root: '/data/sense', fs: old.fs, audit: () => {}, kindOf: () => 'glasses',
      now: () => new Date('2026-12-01T00:00:00.000Z'), transcribe: () => 'ok',
    });
    await p2.ingest('g1', caps, { channel: 'frame', data: 'A' });
    // 判定基准是 cleanup 注入的时刻（不是真实墙钟）：30 小时前该被清；1 小时前该留。
    //   （旧写法用 `Date.now()` 造 mtime、却用固定日期判 ⇒ 只在写脚本那天为真。）
    const cleanupAt = new Date('2026-12-02T06:00:00.000Z');
    const oldMtime = cleanupAt.getTime() - 30 * 3_600_000;
    const keepMtime = cleanupAt.getTime() - 3_600_000;
    for (const [k, v] of old.files) old.files.set(k, { size: v.size, mtimeMs: oldMtime });
    await p2.ingest('g1', caps, { channel: 'frame', data: 'B' });
    const keepFile = [...old.files.keys()].at(-1)!;
    old.files.set(keepFile, { size: 1, mtimeMs: keepMtime });
    const res = p2.cleanup(cleanupAt);
    ok(res.removed >= 1, 'S2-27 超 24h 的原始件被清掉', JSON.stringify(res));
    ok(old.files.has(keepFile), 'S2-28 未超期的件保留');
  }

  // ⑥ 门的接线：默认关（不传 sense ⇒ 404）；非私网先 403；无凭据 401。
  {
    const r404 = await handleInboundRequest(
      { method: 'POST', path: INBOUND_SENSE_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5', body: {} },
      { ...baseDeps, pairing: stubPairing },
    );
    eq(r404.status, 404, 'S2-29 门里没装感知端口 ⇒ 404（不假装收下）');
    const r403 = await handleInboundRequest(
      { method: 'POST', path: INBOUND_SENSE_PATH, headers: {}, remoteAddress: '8.8.8.8', body: {} },
      { ...baseDeps, pairing: stubPairing, sense: port },
    );
    eq(r403.status, 403, 'S2-30 非私网对端 ⇒ 403（围栏先于一切）');
    const r401 = await handleInboundRequest(
      { method: 'POST', path: INBOUND_SENSE_PATH, headers: {}, remoteAddress: '192.168.1.5', body: {} },
      { ...baseDeps, pairing: stubPairing, sense: port },
    );
    eq(r401.status, 401, 'S2-31 无凭据 ⇒ 401');
    const rOk = await handleInboundRequest(
      { method: 'POST', path: INBOUND_SENSE_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
        body: { channel: 'audio', seconds: 2, data: '开门' } },
      { ...baseDeps, pairing: stubPairing, sense: port },
    );
    eq(rOk.status, 200, 'S2-32 认证 + 授权 ⇒ 走通（路由真接线，不是只有模块）');
    // 能力不够的端走同一路由 ⇒ 403（判据：未授权 ⇒ capability_not_granted）
    const rNoCap = await handleInboundRequest(
      { method: 'POST', path: INBOUND_SENSE_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
        body: { channel: 'audio', seconds: 2, data: '开门' } },
      { ...baseDeps, pairing: stubDenyPairing, sense: port },
    );
    eq(rNoCap.status, 403, 'S2-33 未授 `sense_uplink` 的端 ⇒ 403（门不替端口放行）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// S3 · 表达回路（F5 口播 · F6 短意图 · F7 三态）
// ══════════════════════════════════════════════════════════════════════════════
async function sectionS3(): Promise<void> {
  console.log('\n【S3】表达回路（先截断再合成 / 不可用回落文本 / 三态唯一表）');

  const long = '这是一段很长的成果摘要'.repeat(40);
  const plan = planSpeech(long);
  ok(plan.chars <= TTS_DEFAULT_LIMITS.maxChars, 'S3-1 ★送进合成器的字符数 ≤ 120', String(plan.chars));
  ok(plan.truncated && plan.originalChars > plan.chars, 'S3-2 长文本先截断（truncated=true）');
  ok(plan.estSeconds <= TTS_DEFAULT_LIMITS.maxSeconds, 'S3-3 估算时长 ≤ 30 秒', String(plan.estSeconds));
  ok(plan.text.endsWith('……'), 'S3-4 截断有标记（人知道还有下文）');
  eq(planSpeech('  成了。  ').text, '成了。', 'S3-5 空白折平（口播不念换行）');

  const spoken: string[] = [];
  const r1 = await speak('做完了', (t) => { spoken.push(t); return true; });
  ok(r1.ok && r1.spoken === true, 'S3-6 合成成功 ⇒ `spoken:true`');
  eq(spoken, ['做完了'], 'S3-7 送进合成器的就是回落文本（屏与口同源）');
  const r2 = await speak('做完了');
  ok(r2.ok && r2.spoken === false && r2.reason === 'tts_unavailable', 'S3-8 ★合成器缺席 ⇒ `tts_unavailable`（绝不说"已播报"）');
  eq(r2.text, '做完了', 'S3-9 不可用时**回落文本**（不是空回）');
  const r3 = await speak('做完了', () => { throw new Error('boom'); });
  ok(r3.ok && r3.spoken === false, 'S3-10 合成器抛错 ⇒ 同样回落（不把异常当"说过"）');
  ok(!JSON.stringify([r2, r3]).includes('已播报'), 'S3-11 反证：结果里没有"已播报"字样');

  // 短意图 task.*
  eq(TASK_INTENTS.map((i) => i.id), [TASK_START_INTENT, TASK_STATUS_INTENT, TASK_CANCEL_INTENT],
    'S3-12 `task.*` 三条短意图（只加能落到既有工具的）');
  ok(taskIntentRequiresApproval(TASK_START_INTENT), 'S3-13 ★`task.start` 不可逆 ⇒ 必先确认');
  ok(taskIntentRequiresApproval(TASK_CANCEL_INTENT), 'S3-14 `task.cancel` 不可逆 ⇒ 必先确认');
  ok(!taskIntentRequiresApproval(TASK_STATUS_INTENT), 'S3-15 只读的 `task.status` 不要求确认');
  {
    const v = validateTaskIntent({ intent: TASK_START_INTENT, params: { prompt: '把周报发出去', evil: 'x' } });
    ok(!v.ok && v.body.error === 'invalid_params' && JSON.stringify(v.body.errors ?? []).includes('不认识的参数'),
      'S3-16 多余键被**点名**拒（R-20 纪律对任务意图同样生效）', JSON.stringify(!v.ok ? v.body.errors : v));
    const bad = validateTaskIntent({ intent: 'task.nope', params: {} });
    ok(!bad.ok && bad.body.error === 'unknown_intent' && (bad.body.allowed ?? []).length === 3,
      'S3-17 未知意图回允许名（三条）');
    const noAccept = validateTaskIntent({ intent: TASK_START_INTENT, params: { prompt: '写个方案' } });
    ok(noAccept.ok && !('acceptance' in noAccept.params), 'S3-18 验收标准**不编**（用户没给就没有）');
  }

  // 三态：表只一张。
  eq(Object.keys(END_HAPTIC_PATTERN).sort(), [...END_FEEDBACK_STATES].sort(), 'S3-19 ★三态 ↔ 震动编码一一对应（唯一一张表）');
  eq(hapticForState('done').buzzes, 1, 'S3-20 成 ⇒ 一记');
  eq(hapticForState('waiting').buzzes, 2, 'S3-21 等你 ⇒ 两记');
  eq(hapticForState('failed').buzzes, 3, 'S3-22 没成 ⇒ 三记（三态凭手感可区分）');
  ok(hapticDurationMs(END_HAPTIC_PATTERN.waiting) === 80 * 2 + 80, 'S3-23 总时长与编码同源（不另算一遍）');
  eq(feedbackStateOf('completed'), 'done', 'S3-24 状态归一：completed ⇒ done');
  eq(feedbackStateOf('timeout'), 'failed', 'S3-25 状态归一：timeout ⇒ failed');
  eq(feedbackStateOf('一些怪状态'), 'waiting', 'S3-26 认不出 ⇒ `waiting`（请人看一眼，不谎报失败）');
  ok(!/buzzes:\s*\d/.test(readCode('apps/worker-ant-desktop/src/main/index.ts')),
    'S3-27 主进程里没有第二份震动编码（只有 shared-types 那一张表）');
  const fb = feedbackFor('awaiting_approval');
  ok(fb.state === 'waiting' && fb.haptic.buzzes === 2, 'S3-28 待审批 ⇒ 两记（转述同一张表）');
}

// ══════════════════════════════════════════════════════════════════════════════
// S4 · 异步任务与配额（F8 · O2）
// ══════════════════════════════════════════════════════════════════════════════
function sectionS4(): void {
  console.log('\n【S4】异步任务面（提交即返回 / 幂等 / 配额 / 归属）');

  eq(inflightLimitForKind('phone'), 3, 'S4-1 手机在途上限 3');
  eq(inflightLimitForKind('earbuds'), 1, 'S4-2 耳机 1');
  eq(inflightLimitForKind('ring'), 1, 'S4-3 戒指 1');
  eq(inflightLimitForKind('没这形制'), 1, 'S4-4 认不出 ⇒ 1（宁严不松）');
  ok(ASYNC_INFLIGHT_LIMITS.phone === 3, 'S4-5 配额表是真源（不在多处写 3）');

  const audits: AsyncTaskAuditEntry[] = [];
  const tasks = new Map<string, AsyncTaskView & { owner: string }>();
  let seq = 0;
  const store: AsyncTaskStore = {
    create: (input) => {
      const id = `task-${++seq}`;
      tasks.set(id, { taskId: id, state: 'queued', owner: input.terminalId });
      return id;
    },
    status: (id) => tasks.get(id) ?? null,
    inFlight: (terminalId) => [...tasks.values()].filter((t) => t.owner === terminalId && t.state !== 'done').length,
    cancel: (id) => { const t = tasks.get(id); if (!t) return false; tasks.set(id, { ...t, state: 'cancelled' }); return true; },
    ownerOf: (id) => tasks.get(id)?.owner ?? null,
  };
  const port = createAsyncTaskPort({
    store,
    audit: (e) => audits.push(e),
    kindOf: (id) => (id.startsWith('p') ? 'phone' : 'earbuds'),
  });
  const caps = ['task_request', 'intent_control'];

  // ① 提交即返回（同步签名就是判据）。
  const t0 = Date.now();
  const sub = port.submit('p1', caps, { prompt: '整理一下本周会议记录' });
  const elapsed = Date.now() - t0;
  ok(sub.status === 200 && typeof (sub.body as { task_id?: string }).task_id === 'string', 'S4-6 提交 ⇒ 立刻拿到 `task_id`');
  ok(!(sub instanceof Promise), 'S4-7 ★`submit` 是同步的（没有 Promise 可等 ⇒ 耗时与任务时长无关）');
  ok(elapsed < 50, 'S4-8 提交耗时在毫秒级', `${elapsed}ms`);

  // ② 幂等。
  const again = port.submit('p1', caps, { prompt: '整理一下本周会议记录', request_id: 'r-1' });
  const again2 = port.submit('p1', caps, { prompt: '整理一下本周会议记录', request_id: 'r-1' });
  eq((again.body as { task_id: string }).task_id, (again2.body as { task_id: string }).task_id,
    'S4-9 ★同 `request_id` 重提 ⇒ 同一 `task_id`（端断线重试不多出副本）');
  ok((again2.body as { idempotent?: boolean }).idempotent === true, 'S4-10 幂等回放有标记');

  // ③ 配额：手机 3、耳机 1。
  eq(port.submit('p1', ['intent_control'], { prompt: 'x' }).status, 403, 'S4-11 未授 `task_request` ⇒ 403');
  ok(audits.some((a) => a.reason === 'capability_not_granted'), 'S4-12 被拒留痕');
  // 用一台**全新**的手机（`p9`）量配额：前面的用例已在 `p1` 上建过任务，混在一起数不清。
  const p9a = port.submit('p9', caps, { prompt: 'a' });
  const p9b = port.submit('p9', caps, { prompt: 'b' });
  const p9c = port.submit('p9', caps, { prompt: 'c' });
  const p9d = port.submit('p9', caps, { prompt: 'd' });
  ok(p9a.status === 200 && p9b.status === 200 && p9c.status === 200 && p9d.status === 429,
    'S4-13 手机三件都受理、第四件被拦（配额 3）', `${p9a.status}/${p9b.status}/${p9c.status}/${p9d.status}`);
  const busy = p9d;
  eq(busy.status, 429, 'S4-15 超配额 ⇒ 429');
  const busyBody = busy.body as { error?: string; detail?: string };
  eq(busyBody.error, 'busy', 'S4-16 ★响应体 `error=\'busy\'`（与旧同步面同形）');
  ok(typeof busyBody.detail === 'string' && busyBody.detail.length > 0, 'S4-17 带上 `detail`（人话说明限几件）');
  const e1 = port.submit('e1', caps, { prompt: 'x' });
  const e2 = port.submit('e1', caps, { prompt: 'y' });
  ok(e1.status === 200 && e2.status === 429, 'S4-18 耳机只有 1 件在途（第二件就被拦）', `${e1.status}/${e2.status}`);

  // ④ 旧同步面不动。
  ok(/taskInFlight/.test(SRC.calls) && /INBOUND_INVOKE_PATH|invoke/.test(SRC.gate),
    'S4-19 ★旧同步 `task_request` 路径仍在（新面是并存，不是替换）');

  // ⑤ 归属。
  {
    const myTask = (again.body as { task_id: string }).task_id;
    const read = port.status('p1', caps, myTask);
    eq(read.status, 200, 'S4-20 自己的任务 ⇒ 200');
    const other = port.status('p2', caps, myTask);
    eq(other.status, 403, 'S4-21 ★别人的任务 ⇒ 403');
    eq((other.body as { error?: string }).error, 'not_your_task', 'S4-22 拒因 `not_your_task`');
    ok(audits.some((a) => a.reason === 'not_your_task'), 'S4-23 越权读也留痕');
    eq(port.status('p1', caps, 'nope').status, 404, 'S4-24 查无此任务 ⇒ 404（与"不是你的"分开说）');
    const cancelOther = port.cancel('p2', caps, { task_id: myTask });
    eq(cancelOther.status, 403, 'S4-25 叫停别人的任务 ⇒ 403');
    const cancelMine = port.cancel('p1', caps, { task_id: myTask });
    eq(cancelMine.status, 200, 'S4-26 叫停自己的 ⇒ 200');
  }

  // ⑥ 门接线。
  {
    const r404 = handleInboundRequest(
      { method: 'POST', path: INBOUND_TASKS_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
        body: { prompt: 'x' } },
      { ...baseDeps, pairing: stubPairing },
    ) as { status: number };
    eq(r404.status, 404, 'S4-27 门里没装任务端口 ⇒ 404');
    const rOk = handleInboundRequest(
      { method: 'POST', path: INBOUND_TASKS_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
        body: { prompt: '把周报整理成三点', request_id: 'gut-1' } },
      { ...baseDeps, pairing: stubPairing, tasks: port },
    ) as { status: number; body: unknown };
    eq(rOk.status, 200, 'S4-28 `POST /api/v1/tasks` 走通（路由真接线）');
    const id = (rOk.body as { task_id?: string }).task_id ?? '';
    const rGet = handleInboundRequest(
      { method: 'GET', path: `/api/v1/tasks/${id}`, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5' },
      { ...baseDeps, pairing: stubPairing, tasks: port },
    ) as { status: number };
    ok(rGet.status === 200 || rGet.status === 403, `S4-29 \`GET /api/v1/tasks/{id}\` 路由可达（${rGet.status}）`);
    const rTraverse = handleInboundRequest(
      { method: 'GET', path: '/api/v1/tasks/a/b', headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5' },
      { ...baseDeps, pairing: stubPairing, tasks: port },
    ) as { status: number };
    eq(rTraverse.status, 404, 'S4-30 多段 id ⇒ 404（不做路径拼接）');
    const rCancel = handleInboundRequest(
      { method: 'POST', path: INBOUND_TASK_CANCEL_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
        body: { task_id: id } },
      { ...baseDeps, pairing: stubPairing, tasks: port },
    ) as { status: number };
    ok(rCancel.status === 200 || rCancel.status === 409, `S4-31 叫停端点可达（${rCancel.status}）`);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// S5 · 手机带屏端 PWA（F9）
// ══════════════════════════════════════════════════════════════════════════════
function sectionS5(): void {
  console.log('\n【S5】手机壳（只五件事 / 白名单 / 断网如实 / 门牌不破）');

  eq([...PWA_ACTIONS], ['pair', 'tasks', 'approve', 'deliverables', 'voice'], 'S5-1 界面只有五件事');
  eq(Object.keys(PWA_ACTION_LABEL).length, PWA_ACTIONS.length, 'S5-2 五件事都有人话名（加一件须补名）');
  {
    const shell = PWA_ASSETS.find((a) => a.path === '/m/app.js')?.body ?? '';
    for (const a of PWA_ACTIONS) ok(shell.includes(`"${a}"`), `S5-3 壳脚本含动作 ${a}（与服务端常量同步）`);
    const extra = shell.match(/var ACTIONS = \[([\s\S]*?)\];/)?.[1] ?? '';
    eq((extra.match(/\["/g) ?? []).length, PWA_ACTIONS.length, 'S5-4 壳里就五个入口，没有第六件');
  }

  ok(resolvePwaAsset('/m/').ok, 'S5-5 壳首页在白名单里');
  ok(resolvePwaAsset('/m/app.css').ok, 'S5-6 样式在白名单里');
  for (const evil of ['/m/../package.json', '/m/%2e%2e/package.json', '/m/app.js/../../secret', '/m/任意东西']) {
    const r = resolvePwaAsset(evil);
    ok(!r.ok && r.status === 404, `S5-7 ★反证：${evil} ⇒ 404（拼接即拒）`);
  }
  ok(isPwaPath('/m/') && !isPwaPath('/api/v1/capabilities'), 'S5-8 壳路径与数据接口分得开');

  const off = offlineView();
  ok(off.online === false && off.tasks.length === 0 && off.notice.includes('离线'),
    'S5-9 ★断网 ⇒ 如实"离线"且不把缓存旧任务当在跑');

  // 静态件带正确 Content-Type（JSON 包一层就打不开了）
  {
    const r = handleInboundRequest(
      { method: 'GET', path: '/m/', headers: {}, remoteAddress: '192.168.1.5' },
      { ...baseDeps, pairing: stubPairing },
    ) as { status: number; text?: string; contentType?: string };
    eq(r.status, 200, 'S5-10 `GET /m/` ⇒ 200（免凭据）');
    ok((r.contentType ?? '').startsWith('text/html'), 'S5-11 ★Content-Type=text/html（不是 JSON）', r.contentType);
    ok((r.text ?? '').includes('工蚁'), 'S5-12 壳是真的 HTML（不是 JSON 字符串）');
  }
  // 门牌仍免凭据
  {
    const r = handleInboundRequest(
      { method: 'GET', path: '/.well-known/agent.json', headers: {}, remoteAddress: '192.168.1.5' },
      { ...baseDeps },
    ) as { status: number };
    eq(r.status, 200, 'S5-13 ★门牌 `/.well-known/agent.json` 仍免凭据（不因静态路由而破）');
  }
  // 数据接口仍需凭据
  {
    const r = handleInboundRequest(
      { method: 'GET', path: '/api/v1/capabilities', headers: {}, remoteAddress: '192.168.1.5' },
      { ...baseDeps, pairing: stubPairing },
    ) as { status: number };
    eq(r.status, 401, 'S5-14 ★数据接口仍需凭据（壳与数据两条路）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// S6 · 跨端协同（F10 · F11 · F12 · O3）
// ══════════════════════════════════════════════════════════════════════════════
function sectionS6(): void {
  console.log('\n【S6】跨端协同（唯一投递判据 / 有界回放 / 端不是节点）');

  const NOW = 1_800_000_000_000;
  const seen = NOW - 10_000; // 10 秒前见过 ⇒ 在线
  const ends = [
    { terminalId: 'ear-1', kind: 'earbuds', channels: ['voice'], lastSeenAt: seen, lastInteractedAt: NOW - 60_000, approved: true },
    { terminalId: 'ear-2', kind: 'earbuds', channels: ['voice'], lastSeenAt: seen, lastInteractedAt: NOW - 5_000, approved: true },
    { terminalId: 'phone-1', kind: 'phone', channels: ['display', 'voice'], lastSeenAt: seen, approved: true },
    { terminalId: 'old-1', kind: 'earbuds', channels: ['voice'], lastSeenAt: NOW - (PRESENCE_ONLINE_SEC + 10) * 1000, approved: true },
    { terminalId: 'ring-1', kind: 'ring', channels: ['haptic'], lastSeenAt: seen, approved: false },
  ];
  const a = routePresence({ ends, need: 'voice', nowMs: NOW });
  const b = routePresence({ ends, need: 'voice', nowMs: NOW });
  eq(a, b, 'S6-1 ★同一输入 ⇒ 同一输出（可枚举且唯一）');
  eq(a.map((d) => d.rank), [0, 1, 2, 3], 'S6-2 rank 是 0..n 的确定序列');
  eq((a[0]?.target as { terminalId?: string }).terminalId, 'ear-2', 'S6-3 最近交互过的端排第一');
  ok(!a.some((d) => (d.target as { terminalId?: string }).terminalId === 'old-1'), 'S6-4 掉线端不进投递列');
  ok(!a.some((d) => (d.target as { terminalId?: string }).terminalId === 'ring-1'), 'S6-5 未批准的端不进投递列');
  eq(a.at(-1)?.target, { to: 'desktop', channel: 'desktop' }, 'S6-6 桌面永远兜底（账本在桌面）');
  ok(!JSON.stringify(a).includes('nodeId'), 'S6-7 ★输出里没有 `nodeId`（端不是节点）');

  const timedOut = routePresence({ ends, need: 'voice', nowMs: NOW, endTimedOut: true, timedOutEnd: 'ear-2' });
  eq(timedOut.length, 1, 'S6-8 端超时 ⇒ 只剩桌面一条');
  ok(timedOut[0]?.reason.includes('未应答'), 'S6-9 ★如实记"端未应答"（不许静默丢弃）', timedOut[0]?.reason);
  eq(routePresence({ ends, need: 'voice', nowMs: NOW, desktopAvailable: false, endTimedOut: true }), [],
    'S6-10 桌面也不可用且端超时 ⇒ 空列（调用方据此如实说无处可投）');

  // 有界回放
  const events: ThreadEvent[] = [
    { threadId: 'th-1', endId: 'desktop', at: '2026-12-01T01:00:00Z', summary: '接收任务：整理会议记录' },
    { threadId: 'th-1', endId: 'glasses-1', at: '2026-12-01T01:01:00Z', summary: '看到白板：三个待办', attachments: [{ name: 'data/attachments/whiteboard.png', bytes: 90_000 }] },
    { threadId: 'th-1', endId: 'ear-1', at: '2026-12-01T01:02:00Z', summary: '口播回执：三点已整理' },
    { threadId: 'th-1', endId: 'phone-1', at: '2026-12-01T01:03:00Z', summary: '手机确认交付' },
    { threadId: 'th-2', endId: 'other', at: '2026-12-01T01:04:00Z', summary: '别的线程' },
  ];
  const replay = replayThread(events, 'th-1');
  ok(replay.length <= 3, 'S6-11 ★回放条数 ≤3', String(replay.length));
  ok(replay.every((r) => r.summary.length > 0), 'S6-12 每条只含结论（非空摘要）');
  const serialized = JSON.stringify(replay);
  ok(!serialized.includes('data/attachments') && !serialized.includes('whiteboard'),
    'S6-13 ★回放不含附件原文/路径');
  ok(replay.every((r) => r.attachmentCount >= 0), 'S6-14 附件只留个数');
  ok(!serialized.includes('th-2'), 'S6-15 只回本 thread 的事');
  const spans = threadSpansEnds(events, 'th-1');
  ok(spans.ok && spans.ends.length === 4, 'S6-16 同一 `thread_id` 串起 4 个端（判据 ≥3）', spans.ends.join(','));
  const tiny = replayThread(events, 'th-1', { maxChars: 40 });
  ok(tiny.reduce((n, r) => n + r.summary.length, 0) <= 120, 'S6-17 字符上限生效（超了从最早那条丢）');

  // 三态反馈 → 震动（同一张表）
  const fb = feedbackFor('awaiting_approval');
  eq(fb.state, 'waiting', 'S6-18 待审批 ⇒ `waiting`（不是失败）');
  eq(fb.haptic.buzzes, 2, 'S6-19 震动编码取 shared-types 那一张表');
}

// ══════════════════════════════════════════════════════════════════════════════
// S7 · 现实编译器收口（F13 · F14）
// ══════════════════════════════════════════════════════════════════════════════
function sectionS7(): void {
  console.log('\n【S7】现实编译器（四要素 / 不可逆草稿 / 三形态同源）');

  {
    const r = compileDeliverable({ utterance: '帮我整理周报' });
    ok(!r.ok, 'S7-1 要素不全 ⇒ 不出产物');
    if (!r.ok) {
      ok(r.missing.includes('acceptance') && r.missing.includes('carrier'), 'S7-2 ★点名缺哪几项（不笼统说"信息不足"）');
      ok(r.message.includes('怎样算成') && r.message.includes('交付到哪一端'), 'S7-3 缺什么就直接说出来', r.message);
    }
  }
  {
    const r = compileDeliverable({ utterance: '帮我整理周报', acceptance: '三段以内、含待办', carrier: 'screen', reversibility: 'reversible' });
    ok(r.ok && canExecute(r), 'S7-4 四要素齐全且可逆 ⇒ 可执行');
    ok(r.ok && r.summary.includes('三段以内'), 'S7-5 摘要与验收同源（不另编一套）');
  }
  {
    const r = compileDeliverable({ utterance: '把这封邮件发出去', acceptance: '发出去即算成', carrier: 'ear', reversibility: 'irreversible' });
    ok(r.ok && r.draft_state === true, 'S7-6 ★不可逆 ⇒ 草稿态');
    ok(!canExecute(r), 'S7-7 ★反证：草稿态不可执行（跳过确认即失败）');
    const unknown = compileDeliverable({ utterance: '把这封邮件发出去', acceptance: '发出去即算成', carrier: 'ear' });
    ok(unknown.ok && unknown.draft_state === true && unknown.draft.irreversible === true,
      'S7-8 可逆性未知 ⇒ 按不可逆处理（最贵的那种错不放行）');
  }

  const summary = '已整理本周会议记录，产出 3 条待办，详见 data/attachments/weekly.md 与 /Users/me/notes/plan.docx';
  const shapes = shapeAll(summary);
  ok(shapes.ear.length <= SHAPE_EAR_MAX_CHARS, 'S7-9 ★耳形态字数 ≤ 上限', String(shapes.ear.length));
  ok(!shapes.screen.includes('data/attachments') && !shapes.screen.includes('/Users/me'),
    'S7-10 ★屏形态不含文件路径', shapes.screen);
  ok(!shapes.ear.includes('data/attachments'), 'S7-11 耳形态同样去路径（念路径没人听得懂）');
  ok(shapes.ledger.length >= shapes.screen.length, 'S7-12 账本比屏长（同一份摘要，只是剪得少）');
  ok(stripPaths('见 data/x/y.png') === '见（见附件）', 'S7-13 去路径换成人话「见附件」', stripPaths('见 data/x/y.png'));
  ok(shapeFor('ear', summary).startsWith(shapes.ear.slice(0, 20)), 'S7-14 三形态同源（同一次剪裁实现）');
  ok(!/attachments/.test(JSON.stringify(shapes)), 'S7-15 三形态都不带磁盘坐标');
}

// ══════════════════════════════════════════════════════════════════════════════
// §19 A 批：S4 生产存储（落 `wa_tasks`）——真库跑真实现，不喂假 store。
// ══════════════════════════════════════════════════════════════════════════════
function sectionS4Wire(): void {
  console.log('\n【S4-wire】生产接线：异步任务落真任务库（source=terminal）');

  eq(asyncStateOf('pending'), 'queued', 'S4W-1 pending ⇒ queued');
  eq(asyncStateOf('executing'), 'running', 'S4W-2 executing ⇒ running');
  eq(asyncStateOf('paused'), 'running', 'S4W-3 paused 是在途（不是终态）');
  eq(asyncStateOf('completed'), 'done', 'S4W-4 completed ⇒ done');
  eq(asyncStateOf('failed'), 'failed', 'S4W-5 failed ⇒ failed');
  eq(asyncStateOf('archived'), 'cancelled', 'S4W-6 archived ⇒ cancelled');
  eq(asyncStateOf('出格状态'), 'queued', 'S4W-7 不认识 ⇒ queued（绝不谎称 done）');
  ok(asyncTaskTitle('x'.repeat(50)).endsWith('…') && asyncTaskTitle('x'.repeat(50)).length === 41,
    'S4W-8 标题按 40 字截断');

  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE wa_projects (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active');
    CREATE TABLE wa_tasks (
      id TEXT PRIMARY KEY, project_id TEXT, title TEXT, description TEXT DEFAULT '',
      status TEXT DEFAULT 'pending', source TEXT DEFAULT 'user', position_id TEXT DEFAULT '',
      acceptance_criteria TEXT DEFAULT '', priority INTEGER DEFAULT 0,
      context_json TEXT DEFAULT '{}', thread_id TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
    );
  `);
  db.prepare('INSERT INTO wa_projects (id, name) VALUES (?, ?)').run('proj-1', 'AI 终端中转（工蚁内建）');

  const audits: AsyncTaskAuditEntry[] = [];
  const store = createAsyncTaskStore({ db: db as unknown as AsyncTaskStoreDb, ensureProject: () => 'proj-1' });
  const port = createAsyncTaskPort({ store, audit: (e) => audits.push(e), kindOf: () => 'earbuds' });
  const caps = ['task_request'];

  const sub = port.submit('e2', caps, { prompt: '整理本周会议记录', request_id: 'r-1' });
  eq(sub.status, 200, 'S4W-9 真 store 提交 ⇒ 200');
  const id = (sub.body as { task_id: string }).task_id;
  const row = db.prepare('SELECT source, status, context_json, project_id FROM wa_tasks WHERE id = ?').get(id) as
    { source?: string; status?: string; context_json?: string; project_id?: string };
  eq(row.source, 'terminal', 'S4W-10 落库 source=terminal（归属可查）');
  eq(row.status, 'pending', 'S4W-11 落库 pending（既有调度器按此拾取）');
  eq(row.project_id, 'proj-1', 'S4W-12 落库进活跃项目');
  eq(JSON.parse(String(row.context_json)).terminal_id, 'e2', 'S4W-13 终端归属落 context_json');
  eq(store.ownerOf(id), 'e2', 'S4W-14 ownerOf 读回端 id');

  const st = port.status('e2', caps, id);
  eq(st.status, 200, 'S4W-15 自己查任务 ⇒ 200');
  eq((st.body as { state: string }).state, 'queued', 'S4W-16 状态映射 queued');
  eq(port.status('e9', caps, id).status, 403, 'S4W-17 别人查 ⇒ 403');
  eq(port.status('e2', caps, 'nope').status, 404, 'S4W-18 查无此任务 ⇒ 404');
  eq(port.submit('e2', caps, { prompt: '第二件' }).status, 429, 'S4W-19 耳机在途 1 件 ⇒ 第二件 429');
  const replay = port.submit('e2', caps, { prompt: '整理本周会议记录', request_id: 'r-1' });
  eq((replay.body as { task_id: string }).task_id, id, 'S4W-20 幂等重放同一 task_id');

  db.prepare("UPDATE wa_tasks SET status = 'completed' WHERE id = ?").run(id);
  eq((port.status('e2', caps, id).body as { state: string }).state, 'done', 'S4W-21 完成 ⇒ done');
  eq(store.inFlight('e2'), 0, 'S4W-22 完成后不在途');

  const sub2 = port.submit('e2', caps, { prompt: '再来一件' });
  const id2 = (sub2.body as { task_id: string }).task_id;
  eq(port.cancel('e2', caps, { task_id: id2 }).status, 200, 'S4W-23 叫停自己的 ⇒ 200');
  eq((port.status('e2', caps, id2).body as { state: string }).state, 'cancelled', 'S4W-24 叫停 ⇒ cancelled');
  eq(port.cancel('e2', caps, { task_id: id2 }).status, 409, 'S4W-25 二次叫停 ⇒ 409（已终态）');

  db.prepare("INSERT INTO wa_tasks (id, project_id, title, status, source, context_json) VALUES ('u1','proj-1','用户任务','pending','user','{}')").run();
  eq(store.ownerOf('u1'), null, 'S4W-26 用户任务不属于任何端（ownerOf=null）');

  ok(/const asyncTasks = createAsyncTaskPort\(/.test(SRC.index) && /tasks:\s*asyncTasks/.test(SRC.index) && /createAsyncTaskStore\(/.test(SRC.index),
    'S4W-27 ★main/index.ts 真注入 tasks 端口（不是只建文件不接）');
  ok(/ensureRelayProject/.test(SRC.index), 'S4W-28 生产选项目走既有 ensureRelayProject（不另造一套）');

  // §19 B 批：S2 转写链条真接（复用既有 audio-transcribe，不另造 ASR）。
  ok(/transcribe:\s*async/.test(SRC.index) && /makeAudioTranscriber/.test(SRC.index),
    'S2W-1 ★main/index.ts 给感知端口注入 transcribe（复用 makeAudioTranscriber）');
  ok(!/转写链本轮\*\*未装配\*\*/.test(SRC.index), 'S2W-2 ★「未装配」的旧注释已撤（接上了才允许说接上）');
}

// ══════════════════════════════════════════════════════════════════════════════
// §19 D 批：S7 `task.*` 意图 → 任务面（含可选编译草稿态）——直跑生产能力端口。
// ══════════════════════════════════════════════════════════════════════════════
async function sectionS7Wire(): Promise<void> {
  console.log('\n【S7-wire】task.* 意图经能力端口走任务面（含可选编译草稿态）');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  db.exec(`CREATE TABLE wa_external_calls (
    id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, capability TEXT NOT NULL,
    args_json TEXT DEFAULT '{}', result TEXT DEFAULT '', reason TEXT DEFAULT '',
    remote_addr TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now'))
  )`);
  // zx_20261201_3 C1：不可逆 task.start 现在真落计划（生产库一直有这张表；夹具补齐到生产形状）。
  db.exec(`CREATE TABLE wa_intent_plans (
    id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, capability TEXT NOT NULL,
    params_json TEXT NOT NULL DEFAULT '{}', plan_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'planned', source TEXT NOT NULL DEFAULT 'rule',
    created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL, executed_at TEXT,
    result_json TEXT NOT NULL DEFAULT '{}', approval_code TEXT NOT NULL DEFAULT '',
    approval_expires_at TEXT, request_id TEXT NOT NULL DEFAULT '', risk_json TEXT NOT NULL DEFAULT '{}'
  )`);
  db.prepare('INSERT INTO wa_settings (key, value) VALUES (?, ?)').run(LICENSE_SETTING_KEYS.trialStartedAt, new Date().toISOString());

  let submitted = 0;
  let lastSubmit: Record<string, unknown> | null = null;
  const fakeTasks: AsyncTaskPort = {
    submit: (_tid, _caps, body) => {
      submitted++;
      lastSubmit = body as Record<string, unknown>;
      return { status: 200, body: { task_id: 'T-77', state: 'queued' } };
    },
    status: (_tid, _caps, id) => ({ status: 200, body: { task_id: id, state: 'running' } }),
    cancel: (_tid, _caps, body) => ({ status: 200, body: { task_id: (body as { task_id?: string }).task_id, state: 'cancelled' } }),
  };
  const port = createExternalCapabilityPort(db as never, {
    listDevices: () => [],
    controlDevice: async () => ({ ok: false as const, denied: true as const, reason: 'not_used' }),
    tasks: fakeTasks,
  } as never);
  const A = '192.168.1.9';
  const call = (body: unknown, allowed: string[] = ['task_request']) => port.resolveIntent('t1', allowed, body, A);

  const start = await call({ intent: 'task.start', params: { prompt: '帮我整理周报', request_id: 'rq-1' } });
  eq(start.status, 200, 'S7W-1 task.start ⇒ 200');
  eq((start.body as { task_id?: string }).task_id, 'T-77', 'S7W-2 回 task_id（走任务面）');
  eq(submitted, 1, 'S7W-3 简单交办真提交一次');
  eq((lastSubmit as { prompt?: string } | null)?.prompt, '帮我整理周报', 'S7W-4 参数原样透传（prompt）');
  eq((lastSubmit as { request_id?: string } | null)?.request_id, 'rq-1', 'S7W-5 幂等键透传（request_id）');

  const draft = await call({ intent: 'task.start', params: { prompt: '把报价单发出去', acceptance: '对方收到', carrier: 'screen', reversibility: 'irreversible' } });
  eq(draft.status, 202, 'S7W-6 不可逆 ⇒ 202 草稿态');
  eq((draft.body as { draft_state?: boolean }).draft_state, true, 'S7W-7 draft_state=true');
  eq(submitted, 1, 'S7W-8 ★不可逆不提交（等确认）');
  const reversible = await call({ intent: 'task.start', params: { prompt: '整理周报', carrier: 'screen', reversibility: 'reversible' } });
  eq(reversible.status, 200, 'S7W-9 可逆 ⇒ 正常提交（不因缺验收而阻断）');
  eq(submitted, 2, 'S7W-10 可逆真提交');

  const st = await call({ intent: 'task.status', params: { task_id: 'T-77' } });
  eq([st.status, (st.body as { state?: string }).state], [200, 'running'], 'S7W-11 task.status 走任务面');
  const cs = await call({ intent: 'task.cancel', params: { task_id: 'T-77' } });
  eq([cs.status, (cs.body as { state?: string }).state], [200, 'cancelled'], 'S7W-12 task.cancel 走任务面');

  const denied = await call({ intent: 'task.start', params: { prompt: 'x' } }, ['intent_control']);
  eq(denied.status, 403, 'S7W-13 未授 task_request ⇒ 403');
  const noPort = createExternalCapabilityPort(db as never, {
    listDevices: () => [],
    controlDevice: async () => ({ ok: false as const, denied: true as const, reason: 'x' }),
  } as never);
  const r503 = await noPort.resolveIntent('t1', ['task_request'], { intent: 'task.status', params: { task_id: 'T' } }, A);
  eq(r503.status, 503, 'S7W-14 未装任务面 ⇒ 503（不假装受理）');

  ok(/isTaskIntent\(rawIntent\)/.test(SRC.calls) && /compileDeliverable\(/.test(SRC.calls),
    'S7W-15 ★external-calls 真接 task.* 与编译入口');
  ok(/tasks:\s*asyncTasks/.test(SRC.index), 'S7W-16 main/index.ts 把同一任务端口交给能力面');
  db.close();
}

// §19 C 批：S3 系统 TTS 合成器——假子进程测「真出声/失败/超时」三条分支（不真喊）。
function fakeSynthChild(behavior: 'ok' | 'fail' | 'error' | 'hang'): { child: SynthChild; killed: string[] } {
  const handlers: { error?: (e: Error) => void; close?: (c: number | null) => void } = {};
  const killed: string[] = [];
  const child: SynthChild = {
    on(ev: 'error' | 'close', cb: (v: never) => void) {
      if (ev === 'error') handlers.error = cb as unknown as (e: Error) => void;
      else handlers.close = cb as unknown as (c: number | null) => void;
    },
    kill(sig?: NodeJS.Signals) { killed.push(sig ?? 'SIGTERM'); return true; },
  };
  if (behavior === 'ok') setTimeout(() => handlers.close?.(0), 0);
  if (behavior === 'fail') setTimeout(() => handlers.close?.(1), 0);
  if (behavior === 'error') setTimeout(() => handlers.error?.(new Error('boom')), 0);
  return { child, killed };
}

async function sectionTtsWire(): Promise<void> {
  console.log('\n【S3-wire】系统 TTS 合成器（macOS say，失败/超时如实回落）');
  let argv: string[] = [];
  const okChild = fakeSynthChild('ok');
  const synthOk = createSystemSynth({ platform: 'darwin', spawnImpl: (bin, args) => { argv = [bin, ...args]; return okChild.child; } });
  ok(await synthOk('任务完成') === true, 'S3W-1 macOS `say` 退出 0 ⇒ true（真出声）');
  eq(argv, ['say', '任务完成'], 'S3W-2 文本原样交给 `say`（不另拼/不截断——截断在 planSpeech 一处）');

  const nonMac = createSystemSynth({ platform: 'linux', spawnImpl: () => fakeSynthChild('ok').child });
  ok(await nonMac('x') === false, 'S3W-3 非 macOS ⇒ false（不假装播报）');
  ok(await createSystemSynth({ platform: 'darwin', spawnImpl: () => fakeSynthChild('fail').child })('x') === false,
    'S3W-4 非 0 退出 ⇒ false');
  ok(await createSystemSynth({ platform: 'darwin', spawnImpl: () => fakeSynthChild('error').child })('x') === false,
    'S3W-5 spawn 错误 ⇒ false');
  const hang = fakeSynthChild('hang');
  ok(await createSystemSynth({ platform: 'darwin', spawnImpl: () => hang.child, timeoutMs: 20 })('x') === false,
    'S3W-6 超时 ⇒ false（有界，不无限等）');
  ok(hang.killed.includes('SIGTERM'), 'S3W-7 超时先 SIGTERM（先礼后兵）');
}

// §19 F 批：S5 手机端只读面（审批/成果）——真库跑真实现 + 门路由 + 壳真调。
function sectionMobileWire(): void {
  console.log('\n【S5-wire】手机端只读面（审批/成果）——按终端归属过滤');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_intent_plans (id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, params_json TEXT DEFAULT '{}', approval_code TEXT DEFAULT '', approval_expires_at TEXT, risk_json TEXT DEFAULT '{}', status TEXT DEFAULT 'awaiting_approval', created_at TEXT DEFAULT (datetime('now')))`);
  db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')`);
  db.exec(`CREATE TABLE wa_deliverables (id TEXT PRIMARY KEY, task_id TEXT, name TEXT, type TEXT, status TEXT, is_primary INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`);
  const insPlan = db.prepare('INSERT INTO wa_intent_plans (id,terminal_id,approval_code,status) VALUES (?,?,?,?)');
  insPlan.run('p1', 't1', '111111', 'awaiting_approval');
  insPlan.run('p2', 't2', '222222', 'awaiting_approval');
  insPlan.run('p3', 't1', '333333', 'executed');
  db.prepare('INSERT INTO wa_tasks (id,context_json) VALUES (?,?)').run('tA', JSON.stringify({ terminal_id: 't1' }));
  db.prepare('INSERT INTO wa_tasks (id,context_json) VALUES (?,?)').run('tB', JSON.stringify({ terminal_id: 't3' }));
  db.prepare('INSERT INTO wa_deliverables (id,task_id,name,type,status) VALUES (?,?,?,?,?)').run('dA', 'tA', '周报', 'doc', 'completed');
  db.prepare('INSERT INTO wa_deliverables (id,task_id,name,type,status) VALUES (?,?,?,?,?)').run('dB', 'tB', '别人的', 'doc', 'completed');
  const port = createMobileDataPort({ db: db as never });

  const ap = port.approvals('t1', ['task_request']);
  eq(ap.status, 200, 'S5W-1 审批列表 ⇒ 200');
  eq((ap.body as { plans: Array<{ plan_id: string }> }).plans.map((p) => p.plan_id), ['p1'],
    'S5W-2 ★只列本终端待批（别人的、已执行的不列）');
  eq(port.approvals('t1', []).status, 403, 'S5W-3 零能力 ⇒ 403');
  eq(port.approvals('t1', ['intent_control']).status, 200, 'S5W-4 intent_control 即可读自己的审批');

  const dv = port.deliverables('t1', ['task_request']);
  eq(dv.status, 200, 'S5W-5 成果列表 ⇒ 200');
  eq((dv.body as { deliverables: Array<{ id: string }> }).deliverables.map((d) => d.id), ['dA'],
    'S5W-6 ★只列本终端任务的成果（不列别人的）');
  eq(port.deliverables('t1', []).status, 403, 'S5W-7 零能力 ⇒ 403');

  const g = handleInboundRequest(
    { method: 'GET', path: INBOUND_APPROVALS_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5' },
    { ...baseDeps, pairing: stubPairing, mobile: port },
  ) as { status: number };
  eq(g.status, 200, 'S5W-8 门路由 GET /api/v1/approvals 可达');
  const g404 = handleInboundRequest(
    { method: 'GET', path: INBOUND_DELIVERABLES_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5' },
    { ...baseDeps, pairing: stubPairing },
  ) as { status: number };
  eq(g404.status, 404, 'S5W-9 未装 mobile 端口 ⇒ 404');

  ok(/mobile:\s*createMobileDataPort\(/.test(SRC.index), 'S5W-10 ★main/index.ts 真注入 mobile 只读面');
  const shell = PWA_ASSETS.find((a) => a.path === '/m/app.js')?.body ?? '';
  ok(shell.includes('/api/v1/tasks'), 'S5W-11 壳真调 /api/v1/tasks（不是只跳锚点）');
  ok(shell.includes('/api/v1/approvals') && shell.includes('/api/v1/deliverables'), 'S5W-12 壳真调审批/成果端点');
  ok(/sessionStorage/.test(shell) && !/localStorage/.test(shell), 'S5W-13 ★凭据只存 sessionStorage（不写 localStorage）');
  db.close();
}

// ══════════════════════════════════════════════════════════════════════════════
// §19 E 批：S6 完成回执在场投递——端优先/桌面回落/端目标如实待拉取。
async function sectionS6Wire(): Promise<void> {
  console.log('\n【S6-wire】完成回执在场投递（端优先 → 桌面口播；端目标如实待拉取）');
  const now = 1_700_000_000_000;
  const onlineEnd = { terminalId: 'e1', channels: ['voice'], approved: true, lastSeenAt: now - 1000 };
  const offlineEnd = { terminalId: 'e2', channels: ['voice'], approved: true, lastSeenAt: now - 10 * 60_000 };

  let said = '';
  const synthTrue = (t: string) => { said = t; return true; };
  const synthFalse = () => false;

  const rTerm = await deliverReceipt({ ends: [onlineEnd], nowMs: now, title: '周报', status: 'completed', summary: '已整理', synth: synthTrue });
  eq(rTerm.target, 'terminal', 'S6W-1 有在线端 ⇒ 目标端');
  eq(rTerm.spoken, false, 'S6W-2 端目标不谎称已出声');
  eq(rTerm.reason, 'end_delivery_pending', 'S6W-3 端目标如实「待端拉取」');

  // zx_20261201_3 C4-b 改口径：桌面口播改为**显式 opt-in**（缺省不自动念）——
  //   旧断言“默认就念”按新真源改钉成“显式开才念”，并补一条“缺省不念”的正面断言。
  const rQuiet = await deliverReceipt({ ends: [offlineEnd], nowMs: now, title: '周报', status: 'completed', summary: '已整理', synth: synthTrue });
  eq([rQuiet.spoken, rQuiet.reason], [false, 'desktop_speak_disabled'], 'S6W-5b 缺省不自动念（C4-b 新口径）');

  const rDesk = await deliverReceipt({ ends: [offlineEnd], nowMs: now, title: '周报', status: 'completed', summary: '已整理', synth: synthTrue, speakDesktop: true });
  eq(rDesk.target, 'desktop', 'S6W-4 无可用端 ⇒ 回落桌面');
  eq(rDesk.spoken, true, 'S6W-5 显式开 ⇒ 桌面真出声');
  ok(said.includes('周报') && said.includes('已整理'), 'S6W-6 口播文本来自同一份回执措辞');

  const rFail = await deliverReceipt({ ends: [], nowMs: now, title: '周报', status: 'failed', summary: '没做成', synth: synthFalse, speakDesktop: true });
  eq([rFail.target, rFail.spoken, rFail.reason], ['desktop', false, 'tts_unavailable'],
    'S6W-7 合成失败 ⇒ 桌面目标 + tts_unavailable（不谎称）');

  const mapped = endsFromTerminalRows([{ id: 'e9', last_seen_at: '2026-12-01 08:00:00' }], now);
  eq(mapped.length, 1, 'S6W-8 端行映射');
  eq(mapped[0]?.channels, ['voice'], 'S6W-9 缺 channels_json ⇒ 退 [voice]');
  eq(mapped[0]?.approved, true, 'S6W-10 默认已批准');

  ok(/onCompleted/.test(readCode('apps/worker-ant-desktop/src/main/core/notification-core.ts')),
    'S6W-11 notification-core 接 onCompleted 旁挂');
  ok(/WA_PRESENCE_ROUTE/.test(SRC.index) && /deliverReceipt\(/.test(SRC.index),
    'S6W-12 main/index.ts 接在场投递（env 开关缺省关）');
}

(async () => {
  console.log('[rr_zx_20261201_1] 一身多端 · 多形态工蚁与跨形态协同（S1–S7）');
  sectionS1();
  await sectionS2();
  await sectionS3();
  sectionS4();
  sectionS4Wire();
  sectionS5();
  sectionS6();
  sectionS7();
  await sectionS7Wire();
  await sectionTtsWire();
  sectionMobileWire();
  await sectionS6Wire();
  console.log(`\n[rr_zx_20261201_1] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();

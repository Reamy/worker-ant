/**
 * zx_20261201_3 受控回归 —— **收口轮**（C1–C7）：把 zx_20261201_1 的模块接到生产路径。
 *
 * 纪律（承本仓 rr 惯例）：
 *   · 零网络 / 零 electron；库用 `node:sqlite` 内存库，直跑生产实现，不另造等价物；
 *   · 断言只做「取值相等 / 包含 / 源码锚点」，不抄幻数；
 *   · 每条写清“少了哪一跳就会红”。
 *
 * 本文件按批追加：C1 语音→任务（本批） · C2 形制默认/批量 · C3 保留期/采用 · C4 thread/回执 ·
 *   C5 端派活 · C6 成果形态 · C7 IM 语音意图。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  classifyVoiceUtterance,
  isCapturePrompt,
  isIrreversibleUtterance,
} from '../apps/worker-ant-desktop/src/main/core/voice-intake.js';
import { createSensePort, SENSE_CAPABILITY, type SenseAuditEntry, type SenseFs } from '../apps/worker-ant-desktop/src/main/core/sense-ingest.js';
import {
  createExternalCapabilityPort,
  type ExternalCapabilityPort,
} from '../apps/worker-ant-desktop/src/main/core/external-calls.js';
import { createAsyncTaskPort, type AsyncTaskPort } from '../apps/worker-ant-desktop/src/main/core/async-tasks.js';
import { createAsyncTaskStore } from '../apps/worker-ant-desktop/src/main/core/async-task-store.js';
import {
  approveCapabilitiesFor,
  approveTerminal,
  createBatchPairRequests,
  createPairRequest,
  defaultCapabilitiesForTerminal,
} from '../apps/worker-ant-desktop/src/main/core/external-terminals.js';
import { adoptSenseFiles } from '../apps/worker-ant-desktop/src/main/services/sense-adopt.js';
import {
  appendThreadEvent,
  loadThreadEvents,
  renderThreadReplay,
} from '../apps/worker-ant-desktop/src/main/core/thread-events.js';
import {
  ackEndReceipt,
  appendEndReceipt,
  createEndReceiptPort,
  listUnackedReceipts,
  pruneEndReceipts,
} from '../apps/worker-ant-desktop/src/main/core/end-receipts.js';
import { deliverReceipt } from '../apps/worker-ant-desktop/src/main/core/presence-deliver.js';
import {
  handleInboundRequest,
  INBOUND_RECEIPTS_PATH,
  INBOUND_RECEIPT_ACK_PREFIX,
  INBOUND_END_ACTIONS_PATH,
  INBOUND_END_ACTION_RESULT_PREFIX,
} from '../apps/worker-ant-desktop/src/main/core/inbound-gate.js';
import {
  createEndActionPort,
  dispatchEndAction,
  isEndDispatchable,
  reapEndActions,
} from '../apps/worker-ant-desktop/src/main/core/end-dispatch.js';
import { SHAPE_EAR_MAX_CHARS, shapeFor } from '../apps/worker-ant-desktop/src/main/core/deliverable-shape.js';
import { buildSummaryBlock } from '../apps/worker-ant-desktop/src/main/core/im-reply.js';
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

// ── 最小 DDL（照抄生产形状；只为让真实现跑起来）──────────────────────────────
function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.exec(`CREATE TABLE wa_external_calls (
    id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, capability TEXT NOT NULL,
    args_json TEXT DEFAULT '{}', result TEXT DEFAULT '', reason TEXT DEFAULT '',
    remote_addr TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE wa_intent_plans (
    id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, capability TEXT NOT NULL,
    params_json TEXT NOT NULL DEFAULT '{}', plan_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'planned', source TEXT NOT NULL DEFAULT 'rule',
    created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL, executed_at TEXT,
    result_json TEXT NOT NULL DEFAULT '{}', approval_code TEXT NOT NULL DEFAULT '',
    approval_expires_at TEXT, request_id TEXT NOT NULL DEFAULT '', risk_json TEXT NOT NULL DEFAULT '{}'
  )`);
  db.exec(`CREATE TABLE wa_thread_events (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, end_id TEXT NOT NULL,
    kind TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
    attachment_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE wa_end_receipts (
    id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, task_id TEXT NOT NULL,
    state TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', haptic_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT DEFAULT (datetime('now')), acked_at TEXT
  )`);
  db.exec(`CREATE TABLE wa_end_actions (
    id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL, kind TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL,
    delivered_at TEXT, result_json TEXT NOT NULL DEFAULT '{}', fallback_task_id TEXT
  )`);
  db.exec(`CREATE TABLE wa_tasks (
    id TEXT PRIMARY KEY, project_id TEXT, title TEXT, description TEXT DEFAULT '',
    status TEXT DEFAULT 'pending', source TEXT DEFAULT 'user', position_id TEXT DEFAULT '',
    acceptance_criteria TEXT DEFAULT '', priority INTEGER DEFAULT 0,
    context_json TEXT DEFAULT '{}', thread_id TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
  )`);
  // 试用中 ⇒ Team（与真机 14 天试用同一条路）
  db.prepare('INSERT INTO wa_settings (key,value) VALUES (?,?)').run('license.trial_started_at', new Date().toISOString());
  return db;
}

function makeFs(): { fs: SenseFs; files: Map<string, { size: number; mtimeMs: number }>; bytes: Map<string, Uint8Array>; writes: string[] } {
  const files = new Map<string, { size: number; mtimeMs: number }>();
  const bytes = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const writes: string[] = [];
  let tick = 1_000;
  return {
    files,
    bytes,
    writes,
    fs: {
      mkdir: (dir) => { dirs.add(dir); },
      writeFile: (file, data) => {
        const buf = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
        files.set(file, { size: buf.length, mtimeMs: tick++ });
        bytes.set(file, buf);
        writes.push(file);
        dirs.add(file.slice(0, file.lastIndexOf('/')));
      },
      list: (dir) => {
        const names = new Set<string>();
        for (const d of dirs) if (d !== dir && d.startsWith(`${dir}/`)) names.add(d.slice(dir.length + 1).split('/')[0]!);
        for (const f of files.keys()) if (f.startsWith(`${dir}/`)) names.add(f.slice(dir.length + 1).split('/')[0]!);
        return [...names];
      },
      stat: (file) => files.get(file) ?? null,
      remove: (file) => { files.delete(file); },
    },
  };
}

function makeTerminalDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)`);
  db.exec(`CREATE TABLE wa_external_terminals (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    pair_code TEXT NOT NULL, key_prefix TEXT, secret_hash TEXT,
    capabilities_json TEXT NOT NULL DEFAULT '[]', last_remote_addr TEXT, last_seen_at TEXT,
    created_at TEXT DEFAULT (datetime('now')), approved_at TEXT, revoked_at TEXT, delivered_at TEXT,
    grant_expires_at TEXT, scope_json TEXT NOT NULL DEFAULT '{}', rate_json TEXT NOT NULL DEFAULT '{}',
    linkage_allowed INTEGER NOT NULL DEFAULT 1, source TEXT DEFAULT 'remote', card_intents_json TEXT DEFAULT '[]',
    kind TEXT DEFAULT 'other', channels_json TEXT DEFAULT '[]', owner_id TEXT DEFAULT 'local'
  )`);
  db.prepare('INSERT INTO wa_settings (key,value) VALUES (?,?)').run('license.trial_started_at', new Date().toISOString());
  return db;
}

function fakeTasks(): { tasks: AsyncTaskPort; submits: Array<{ terminalId: string; caps: readonly string[]; body: Record<string, unknown> }> } {
  const submits: Array<{ terminalId: string; caps: readonly string[]; body: Record<string, unknown> }> = [];
  const tasks: AsyncTaskPort = {
    submit(terminalId, caps, body) {
      const b = body as Record<string, unknown>;
      submits.push({ terminalId, caps, body: b });
      return { status: 200, body: { task_id: 'task-from-voice', state: 'queued' } };
    },
    status() { return { status: 200, body: { task_id: 'x', state: 'queued' } }; },
    cancel() { return { status: 200, body: { ok: true } }; },
  };
  return { tasks, submits };
}

// ══════════════════════════════════════════════════════════════════════════════
// C1 · 语音 → 任务主线闭合
// ══════════════════════════════════════════════════════════════════════════════
async function sectionC1(): Promise<void> {
  console.log('\n【C1】语音→任务（可逆直交 / 不可逆草稿 / 批准才执行）');

  // ① 纯分类器
  {
    const r = classifyVoiceUtterance('帮我把周报整理成三段');
    eq(r.kind, 'task', 'C1-1 普通交办 ⇒ 任务');
    ok(r.kind === 'task' && r.reversible === true, 'C1-2 普通交办 ⇒ 可逆');
    const bad = classifyVoiceUtterance('把这封邮件发出去');
    ok(bad.kind === 'task' && bad.reversible === false, 'C1-3 ★含“发” ⇒ 不可逆（必须确认）');
    eq(classifyVoiceUtterance('   ').kind, 'none', 'C1-4 空白 ⇒ 不建任务');
    eq(classifyVoiceUtterance('今天天气不错').kind, 'none', 'C1-4b ★闲聊不建任务（unrecognized）');
    eq(classifyVoiceUtterance('嗯').kind, 'none', 'C1-4c 语气词不建任务');
    eq(classifyVoiceUtterance('x'.repeat(5000)).kind, 'none', 'C1-5 超长 ⇒ 不建任务');
    eq(classifyVoiceUtterance('x'.repeat(600)).kind, 'none', 'C1-5b >500 字 ⇒ 与 `task.start` 同一把尺（不出现分类过后被 400 拒）');
    {
      const acc = classifyVoiceUtterance('把邮件发出去，对方收到就算成');
      ok(acc.kind === 'task' && acc.reversible === false, 'C1-5c 不可逆仍判不可逆');
      ok(acc.kind === 'task' && !!acc.acceptance && acc.acceptance.includes('对方收到'), 'C1-5d ★用户说出的验收被显式抽取（不编）', acc.kind === 'task' ? String(acc.acceptance) : '');
      ok(classifyVoiceUtterance('把那封邮件删了').kind === 'task' && classifyVoiceUtterance('把那封邮件删了').reversible === false, 'C1-5e ★“删了”也判不可逆');
      ok(classifyVoiceUtterance('清空聊天记录').kind === 'task' && classifyVoiceUtterance('清空聊天记录').reversible === false, 'C1-5f ★“清空”也判不可逆');
      ok(isCapturePrompt('记一下：周五交周报'), 'C1-5g “记一下”识别为轻活');
      ok(!isCapturePrompt('今天天气不错'), 'C1-5h 闲聊不是轻活');
    }
    ok(isIrreversibleUtterance('删掉这个文件'), 'C1-6 不可逆词判定可单测');
  }

  // ② 感知端口：转写成功后交给 onUtterance，并把结果带回响应
  {
    const audits: SenseAuditEntry[] = [];
    const mem = makeFs();
    const seen: string[] = [];
    const port = createSensePort({
      root: '/data/sense',
      fs: mem.fs,
      audit: (e) => audits.push(e),
      kindOf: () => 'earbuds',
      now: () => new Date('2026-12-01T03:00:00.000Z'),
      transcribe: async () => '帮我把周报整理成三段',
      onUtterance: async (input) => {
        seen.push(`${input.terminalId}|${input.threadId ?? ''}|${input.text}`);
        return { taskId: 'task-from-voice' };
      },
    });
    const r = await port.ingest('ear-1', [SENSE_CAPABILITY], { channel: 'audio', seconds: 3, data: 'x', thread_id: 'th-1' });
    eq(r.status, 200, 'C1-7 音频上行收下');
    eq(seen, ['ear-1|th-1|帮我把周报整理成三段'], 'C1-8 ★转写文本真交给 onUtterance（带 thread_id）');
    eq((r.body as { intake?: { task_id?: string } }).intake?.task_id, 'task-from-voice', 'C1-9 受理结果随响应回给端');
  }

  // M-5：音频件按 mime 落**真实字节 + 真实扩展名**（不是 base64 文本 / .txt）
  {
    const mem = makeFs();
    const port = createSensePort({
      root: '/data/sense', fs: mem.fs, audit: () => {}, kindOf: () => 'earbuds',
      now: () => new Date('2026-12-01T03:00:00.000Z'), transcribe: async () => 'ok',
    });
    const b64 = Buffer.from([1, 2, 3, 4]).toString('base64');
    const r = await port.ingest('ear-1', [SENSE_CAPABILITY], { channel: 'audio', seconds: 1, data: b64, mime: 'audio/mpeg' });
    eq(r.status, 200, 'C1-30 音频上行收下');
    const written = mem.writes[0] ?? '';
    ok(written.endsWith('.mp3'), 'C1-31 ★按 mime 落真实扩展名（不是 .txt）', written);
    eq([...(mem.bytes.get(written) ?? [])], [1, 2, 3, 4], 'C1-32 ★落盘是解码后的字节（不是 base64 文本）');
  }

  // ③ 端口：可逆 ⇒ 直接提交；不可逆 ⇒ 只落计划、不提交
  const db = makeDb();
  const { tasks, submits } = fakeTasks();
  const port: ExternalCapabilityPort = createExternalCapabilityPort(db as never, {
    listDevices: () => [],
    controlDevice: async () => ({ ok: true, result: 'noop' }),
    tasks,
    now: () => new Date('2026-12-01T03:00:00.000Z'),
  });
  {
    const r = await port.resolveIntent('ear-1', ['task_request'], {
      intent: 'task.start',
      params: { prompt: '帮我把周报整理成三段', reversibility: 'reversible', request_id: 'r1' },
    });
    eq(r.status, 200, 'C1-10 可逆 ⇒ 直接受理');
    eq(submits.length, 1, 'C1-11 ★可逆 ⇒ 真提交任务（不是只回文本）');
  }
  {
    const before = submits.length;
    const r = await port.resolveIntent('ear-1', ['task_request'], {
      intent: 'task.start',
      params: { prompt: '把这封邮件发出去', acceptance: '发出即算成', carrier: 'ear', reversibility: 'irreversible', request_id: 'r2' },
    });
    const body = r.body as { approvalRequired?: boolean; planId?: string; approvalCode?: string };
    eq(r.status, 202, 'C1-12 不可逆 ⇒ 202 草稿');
    ok(body.approvalRequired === true && !!body.planId && !!body.approvalCode, 'C1-13 ★带 planId + 批准码（不是空口说“需要确认”）');
    // I-3：语音自己**说出**验收 ⇒ 草稿可达（不是只有测试显式传 acceptance 才能落草稿）
    {
      const acc = classifyVoiceUtterance('把邮件发出去，对方收到就算成');
      const rAcc = await port.resolveIntent('ear-1', ['task_request'], {
        intent: 'task.start',
        params: {
          prompt: acc.kind === 'task' ? acc.prompt : '',
          ...(acc.kind === 'task' && acc.acceptance ? { acceptance: acc.acceptance } : {}),
          carrier: 'desk', reversibility: 'irreversible', request_id: 'r-acc',
        },
      });
      ok(rAcc.status === 202 && !!((rAcc.body as { planId?: string }).planId), 'C1-13b ★语音不可逆 + 用户给验收 ⇒ 真落草稿（剧本 B 可达）');
    }
    eq(submits.length, before, 'C1-14 ★批准前一件都不提交');
    const planId = String(body.planId);
    const code = String(body.approvalCode);
    const bad = await port.approveIntent('ear-1', ['task_request'], { planId, code: '000000' });
    eq(bad.status, 403, 'C1-15 错码 ⇒ 403');
    eq(submits.length, before, 'C1-16 错码 ⇒ 不提交');
    const other = await port.approveIntent('phone-9', ['task_request'], { planId, code });
    eq(other.status, 403, 'C1-17 别端的计划 ⇒ 403');
    const good = await port.approveIntent('ear-1', ['task_request'], { planId, code });
    eq(good.status, 200, 'C1-18 批准 ⇒ 200');
    eq(submits.length, before + 1, 'C1-19 ★批准后才提交');
    const again = await port.approveIntent('ear-1', ['task_request'], { planId, code });
    eq(again.status, 409, 'C1-20 重复批准 ⇒ 409（只执行一次）');
    eq(submits.length, before + 1, 'C1-21 重复批准不多提交');
  }
  {
    const before = submits.length;
    const r = await port.resolveIntent('ear-1', ['task_request'], {
      intent: 'task.start',
      params: { prompt: '把这封邮件发出去', reversibility: 'irreversible', request_id: 'r3' },
    });
    eq(r.status, 202, 'C1-22 不可逆但缺验收 ⇒ 仍 202');
    const body = r.body as { reason?: string; approvalRequired?: boolean };
    eq(body.reason, 'need_acceptance', 'C1-23 ★缺验收 ⇒ 点名缺什么（不替用户编）');
    eq(submits.length, before, 'C1-24 缺验收 ⇒ 不提交');
  }
  {
    const r = await port.resolveIntent('ear-1', ['intent_control'], {
      intent: 'task.start',
      params: { prompt: '整理周报' },
    });
    eq(r.status, 403, 'C1-25 未授 task_request ⇒ 403');
  }

  // ④ 生产接线锚点
  {
    const sense = readCode('apps/worker-ant-desktop/src/main/core/sense-ingest.ts');
    const index = readCode('apps/worker-ant-desktop/src/main/index.ts');
    const calls = readCode('apps/worker-ant-desktop/src/main/core/external-calls.ts');
    const gate = readCode('apps/worker-ant-desktop/src/main/core/inbound-gate.ts');
    ok(/onUtterance/.test(sense), 'C1-26 sense-ingest 有 onUtterance 注入口');
    ok(/onUtterance\s*:/.test(index) && /classifyVoiceUtterance/.test(index), 'C1-27 ★main/index.ts 真注入语音分类');
    ok(/approveIntent\s*\(/.test(calls), 'C1-28 能力端口有 approveIntent（批准后提交）');
    ok(/INBOUND_INTENT_APPROVE_PATH/.test(gate), 'C1-29 门有批准端点常量');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C2 · 形制默认权限 / 批量配对 / 面板可达
// ══════════════════════════════════════════════════════════════════════════════
function sectionC2(): void {
  console.log('\n【C2】形制默认权限 / 批量配对 / 面板可达');

  {
    const db = makeTerminalDb();
    const r = createPairRequest(db, '手机', undefined, { kind: 'phone', channels: ['display', 'voice'] });
    eq(approveCapabilitiesFor(db, r.pairingId), ['intent_control', 'task_request'],
      'C2-1 ★未显式传能力 ⇒ 按形制取默认（手机含 task_request）');
    eq(defaultCapabilitiesForTerminal(db, r.pairingId), ['intent_control', 'task_request'], 'C2-2 读口同源');
    const a = approveTerminal(db, r.pairingId, approveCapabilitiesFor(db, r.pairingId));
    ok(a.ok, 'C2-3 批准成功');
    const row = db.prepare('SELECT capabilities_json FROM wa_external_terminals WHERE id = ?').get(r.pairingId) as { capabilities_json?: string };
    ok(String(row.capabilities_json).includes('task_request'), 'C2-4 ★库里真带上 task_request（不是只算不用）');
  }
  {
    const db = makeTerminalDb();
    const r = createPairRequest(db, '眼镜', undefined, { kind: 'glasses', channels: ['sight', 'voice', 'display'] });
    const caps = approveCapabilitiesFor(db, r.pairingId);
    ok(!caps.includes('device_control'), 'C2-5 眼镜默认不含 device_control');
    eq(caps, ['intent_control'], 'C2-6 眼镜默认只 intent_control');
  }
  {
    const db = makeTerminalDb();
    const r = createPairRequest(db, '老端', undefined, {});
    eq(approveCapabilitiesFor(db, r.pairingId), ['intent_control'], 'C2-7 老端 other ⇒ 全局缺省逐字不变');
    eq(approveCapabilitiesFor(db, r.pairingId, []), [], 'C2-8 显式空数组 ⇒ 只配对不授予（不被默认覆盖）');
  }
  {
    const db = makeTerminalDb();
    const batch = createBatchPairRequests(db, [
      { name: '眼镜', kind: 'glasses' }, { name: '耳机', kind: 'earbuds' }, { name: '戒指', kind: 'ring' },
    ], { owner: 'me' });
    ok(batch.ok, 'C2-9 批量签发成功');
    if (batch.ok) {
      eq(batch.ends.length, 3, 'C2-10 3 条 pending');
      const hashes = new Set<string>();
      for (const e of batch.ends) {
        const a = approveTerminal(db, e.pairingId, approveCapabilitiesFor(db, e.pairingId));
        ok(a.ok, `C2-11 逐条批准（${e.name}）`, JSON.stringify(a));
        const row = db.prepare('SELECT secret_hash FROM wa_external_terminals WHERE id = ?').get(e.pairingId) as { secret_hash?: string };
        hashes.add(String(row.secret_hash ?? ''));
      }
      eq(hashes.size, 3, 'C2-12 ★3 个不同 secret_hash（批量≠一把钥匙）');
    }
  }

  // 生产接线锚点
  {
    const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/external.ipc.ts');
    const shell = readCode('apps/worker-ant-desktop/src/main/core/pwa-shell.ts');
    const peers = readCode('apps/worker-ant-desktop/renderer/src/pages/PeersPage.tsx');
    const lib = readCode('apps/worker-ant-desktop/renderer/src/lib/ipc.ts');
    ok(/external:batchRequest/.test(ipc), 'C2-13 IPC 注册 external:batchRequest');
    ok(/approveCapabilitiesFor\(/.test(ipc), 'C2-14 ★批准路径真用按形制默认（不是死导入）');
    ok(/kind_label/.test(peers) && /batchRequest/.test(peers), 'C2-15 面板显示形制 + 批量入口');
    ok(/batchRequest/.test(lib), 'C2-16 renderer IPC 绑定批量签发');
    ok(/kind:\s*'phone'/.test(shell), 'C2-17 PWA 配对自报 phone');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C3 · 感知保留期 job + 采用件登记
// ══════════════════════════════════════════════════════════════════════════════
function sectionC3(): void {
  console.log('\n【C3】感知保留期 job + 采用件登记');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sense-adopt-'));
  try {
    const day = '2026-12-01';
    fs.mkdirSync(path.join(dir, 'sense', day), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sense', day, 'ear-1-123-audio.txt'), '帮我把周报整理成三段');
    fs.writeFileSync(path.join(dir, 'sense', day, 'phone-9-456-audio.txt'), '别人的件');

    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT DEFAULT '{}')`);
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t1', JSON.stringify({ terminal_id: 'ear-1' }));
    db.prepare('INSERT INTO wa_tasks (id, context_json) VALUES (?, ?)').run('t2', JSON.stringify({ terminal_id: 'phone-9' }));

    const r = adoptSenseFiles({ db, dataDir: dir, terminalId: 'ear-1', taskId: 't1', files: ['ear-1-123-audio.txt'], now: new Date('2026-12-01T03:00:00Z') });
    ok(r.ok && r.adopted === 1, 'C3-1 ★本端 sense 件被采用（复制 + 登记）', JSON.stringify(r));
    const copied = fs.existsSync(path.join(dir, 'attachments', '20261201', 'ear-1-123-audio.txt'));
    ok(copied, 'C3-2 件落 attachments/<UTC日期 YYYYMMDD>/');
    ok(fs.existsSync(path.join(dir, 'sense', day, 'ear-1-123-audio.txt')), 'C3-3 ★复制不搬移（源件留在 sense 根，交给保留期清理）');
    const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t1') as { context_json?: string };
    const att = JSON.parse(String(row.context_json ?? '{}')).attachments as unknown[];
    ok(Array.isArray(att) && att.length === 1, 'C3-4 任务 attachments 登记 1 件');

    // M-5：音频件采用后必须是**真实字节 + 真实扩展名**（不是 base64 文本）
    fs.writeFileSync(path.join(dir, 'sense', day, 'ear-1-999-audio.mp3'), Buffer.from([9, 8, 7]));
    const rAudio = adoptSenseFiles({ db, dataDir: dir, terminalId: 'ear-1', taskId: 't1', files: ['ear-1-999-audio.mp3'], now: new Date('2026-12-01T03:00:00Z') });
    ok(rAudio.ok && rAudio.adopted === 1, 'C3-4b ★音频采用件被复制', JSON.stringify(rAudio));
    const copiedAudio = fs.readFileSync(path.join(dir, 'attachments', '20261201', 'ear-1-999-audio.mp3'));
    eq([...copiedAudio], [9, 8, 7], 'C3-4c ★采用的是原始字节（不是 base64 文本）');

    const otherTask = adoptSenseFiles({ db, dataDir: dir, terminalId: 'ear-1', taskId: 't2', files: ['ear-1-123-audio.txt'] });
    ok(!otherTask.ok && otherTask.reason === 'not_your_task', 'C3-5 ★别端的任务 ⇒ 整批拒（不替别人挂件）');

    const otherFile = adoptSenseFiles({ db, dataDir: dir, terminalId: 'ear-1', taskId: 't1', files: ['phone-9-456-audio.txt'] });
    ok(otherFile.ok && otherFile.adopted === 0 && otherFile.failures.some((f) => f.error === 'not_your_sense_file'),
      'C3-6 ★别端的件 ⇒ 拒（只认本端前缀）');

    const traversal = adoptSenseFiles({ db, dataDir: dir, terminalId: 'ear-1', taskId: 't1', files: ['../package.json'] });
    ok(traversal.ok && traversal.adopted === 0 && traversal.failures.some((f) => f.error === 'not_your_sense_file'),
      'C3-7 ★路径穿越 ⇒ 拒（不拼用户输入）');

    const none = adoptSenseFiles({ db, dataDir: dir, terminalId: 'ear-1', taskId: 't1', files: [] });
    ok(!none.ok && none.reason === 'no_files', 'C3-8 空批 ⇒ 如实拒');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 生产接线锚点
  {
    const jobs = readCode('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    const index = readCode('apps/worker-ant-desktop/src/main/index.ts');
    ok(/sense-retention/.test(jobs) && /senseCleanup/.test(jobs), 'C3-9 ★后台作业注册 sense-retention 并调 senseCleanup');
    ok(/const sensePort = createSensePort\(/.test(index), 'C3-10 main/index.ts 把 sense 端口上提（gate 与 job 共用一份）');
    ok(/senseCleanup:\s*\(\)\s*=>\s*sensePort\.cleanup\(\)/.test(index), 'C3-11 registerAllJobs 真注入清理函数');
    ok(/sense:\s*sensePort/.test(index), 'C3-12 gate 真用同一实例（没有第二份端口）');
    ok(/adoptSenseFiles\(\{/.test(index) && /onTaskSubmitted/.test(index), 'C3-13 ★main/index.ts 真接采用（可逆 + 批准后两条路）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C4-a · thread 事件与有界回放接线
// ══════════════════════════════════════════════════════════════════════════════
async function sectionC4a(): Promise<void> {
  console.log('\n【C4-a】thread 真回放（事件落库 / 有界 / 进上下文）');

  const db = makeDb();
  appendThreadEvent(db, { threadId: 'th-1', endId: 'glasses-1', kind: 'sense', summary: '看到白板：三个待办', attachmentCount: 1 });
  appendThreadEvent(db, { threadId: 'th-1', endId: 'ear-1', kind: 'task', summary: '整理白板待办' });
  appendThreadEvent(db, { threadId: 'th-1', endId: 'desktop', kind: 'done', summary: '已整理成三条待办' });
  appendThreadEvent(db, { threadId: 'th-1', endId: 'phone-1', kind: 'ack', summary: '手机确认' });
  appendThreadEvent(db, { threadId: 'th-1', endId: 'desktop', kind: 'done', summary: '第四条' });
  appendThreadEvent(db, { threadId: 'th-2', endId: 'other', kind: 'task', summary: '别的线程' });

  const events = loadThreadEvents(db, 'th-1');
  eq(events.length, 5, 'C4-1 事件真落库（按 thread 取回）');
  const text = renderThreadReplay(db, 'th-1') ?? '';
  ok(text.includes('<thread-replay>') && text.includes('</thread-replay>'), 'C4-2 ★回放块真生成');
  ok((text.match(/^- \[/gm) ?? []).length <= 3, 'C4-3 ★回放条数 ≤3');
  ok(text.length <= 400, 'C4-4 回放总量 ≤400 字', String(text.length));
  ok(!text.includes('白板.png') && !/attachments\//.test(text), 'C4-5 ★不含附件原文/路径');
  ok(!text.includes('别的线程'), 'C4-6 只回本 thread 的事');
  eq(renderThreadReplay(db, 'th-none'), null, 'C4-7 无事件 ⇒ 不注入空块');

  // 感知上行写 thread 事件（真端口 + 注入的 onThreadEvent）
  {
    const mem = makeFs();
    const seen: Array<{ threadId: string | null; summary: string }> = [];
    const port = createSensePort({
      root: '/data/sense', fs: mem.fs, audit: () => {}, kindOf: () => 'glasses',
      now: () => new Date('2026-12-01T03:00:00Z'), transcribe: async () => '帮我看这张图',
      onThreadEvent: (e) => seen.push({ threadId: e.threadId, summary: e.summary }),
    });
    await port.ingest('glasses-1', [SENSE_CAPABILITY], { channel: 'audio', seconds: 2, data: 'x', thread_id: 'th-1' });
    eq(seen, [{ threadId: 'th-1', summary: '帮我看这张图' }], 'C4-8 ★感知上行写 thread 事件（带 thread_id）');
  }

  // 异步任务提交写 thread 事件
  {
    let created = 0;
    const seen: Array<{ threadId: string | null; summary: string }> = [];
    const port = createAsyncTaskPort({
      store: {
        create: () => { created++; return 'T-1'; },
        status: () => ({ taskId: 'T-1', state: 'queued' }),
        inFlight: () => 0,
        cancel: () => true,
        ownerOf: () => 'phone-1',
      },
      audit: () => {},
      kindOf: () => 'phone',
      onThreadEvent: (e) => seen.push({ threadId: e.threadId, summary: e.summary }),
    });
    const r = port.submit('phone-1', ['task_request'], { prompt: '整理周报', thread_id: 'th-1' });
    eq(r.status, 200, 'C4-9 异步任务受理');
    eq(created, 1, 'C4-10 真建一件');
    eq(seen.length, 1, 'C4-11 ★任务提交写 thread 事件');
    eq(seen[0]?.threadId, 'th-1', 'C4-12 thread_id 透传');
  }

  // 生产接线锚点
  {
    const ctx = readCode('apps/worker-ant-desktop/src/main/core/exec-context.ts');
    const index = readCode('apps/worker-ant-desktop/src/main/index.ts');
    ok(/thread_id/.test(ctx) && /renderThreadReplay/.test(ctx), 'C4-13 ★执行上下文读 thread_id 并注入回放');
    ok(/'thread'/.test(ctx), 'C4-14 回放块登记进 CONTEXT_BLOCK_ORDER');
    ok(/appendThreadEvent\(/.test(index), 'C4-15 main/index.ts 真写 thread 事件（任务完成等）');
  }

  // I-1：真 store 把 thread_id 写进**列**（`onCompleted` 从列读；只写 context_json 会让完成事件断线）
  {
    const db2 = makeDb();
    const store = createAsyncTaskStore({ db: db2 as never, ensureProject: () => 'p1' });
    const id = store.create({ terminalId: 'ear-1', kind: 'earbuds', requestId: null, prompt: '整理周报', acceptance: null, threadId: 'th-1' });
    const row = db2.prepare('SELECT thread_id FROM wa_tasks WHERE id = ?').get(id) as { thread_id?: string };
    eq(row.thread_id, 'th-1', 'C4-16 ★thread_id 真写进列（完成事件读得到）');
  }

  // I-2：>20 条时回放取**最近** 3 条，不是最旧区间
  {
    const db3 = makeDb();
    for (let i = 1; i <= 25; i++) {
      appendThreadEvent(db3, { threadId: 'th-many', endId: 'e', kind: 'k', summary: `第${i}条` });
    }
    const text = renderThreadReplay(db3, 'th-many') ?? '';
    ok(text.includes('第25条') && text.includes('第24条') && text.includes('第23条'), 'C4-17 ★>20 条时回放取最近 3 条');
    ok(!text.includes('第1条') && !text.includes('第18条'), 'C4-18 不回最旧区间');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C4-b · 端回执拉取 + 三态 + 桌面口播解耦
// ══════════════════════════════════════════════════════════════════════════════
async function sectionC4b(): Promise<void> {
  console.log('\n【C4-b】端回执拉取 / 三态震动 / 桌面口播解耦');

  const db = makeDb();
  const haptic = { buzzes: 1, ms: 200, gapMs: 0 };
  const r1 = appendEndReceipt(db, { terminalId: 'ear-1', taskId: 't1', state: 'done', text: '周报做完了', haptic });
  const r2 = appendEndReceipt(db, { terminalId: 'ear-1', taskId: 't2', state: 'waiting', text: '等你确认', haptic: { buzzes: 2, ms: 80, gapMs: 80 } });
  appendEndReceipt(db, { terminalId: 'phone-1', taskId: 't3', state: 'failed', text: '没成', haptic: { buzzes: 3, ms: 100, gapMs: 80 } });

  eq(listUnackedReceipts(db, 'ear-1').length, 2, 'C4B-1 只列本端未 ack 的回执');
  eq(listUnackedReceipts(db, 'phone-1').length, 1, 'C4B-2 别端只看到自己的');
  eq(ackEndReceipt(db, 'ear-1', r1), 'ok', 'C4B-3 ack 成功');
  eq(ackEndReceipt(db, 'ear-1', r1), 'already_acked', 'C4B-4 二次 ack ⇒ already_acked');
  eq(ackEndReceipt(db, 'phone-1', r2), 'not_found', 'C4B-5 别端 ack ⇒ not_found（不泄露存在性）');
  eq(listUnackedReceipts(db, 'ear-1').length, 1, 'C4B-6 ack 后不再返回');

  // 清理：只删已 ack 且超 30 天；未 ack 的永不自动删
  db.prepare("UPDATE wa_end_receipts SET created_at = datetime('now','-40 days'), acked_at = datetime('now') WHERE id = ?").run(r1);
  db.prepare("UPDATE wa_end_receipts SET created_at = datetime('now','-40 days') WHERE id = ?").run(r2);
  eq(pruneEndReceipts(db, Date.now(), 30), 1, 'C4B-7 ★只清已 ack 且超期的');
  ok(listUnackedReceipts(db, 'ear-1').some((r) => r.id === r2), 'C4B-8 未 ack 的旧件仍保留（端断网回来取得到）');
  // M-2：每端未 ack 有界（200 条，超出淘汰最旧）
  {
    const dbCap = makeDb();
    for (let i = 0; i < 205; i++) {
      appendEndReceipt(dbCap, { terminalId: 'ear-cap', taskId: `t${i}`, state: 'done', text: `r${i}`, haptic });
    }
    const rows = listUnackedReceipts(dbCap, 'ear-cap', 1000);
    eq(rows.length, 200, 'C4B-8b ★每端未 ack 最多 200（有界，不无限增长）');
    ok(rows.some((r) => r.taskId === 't204'), 'C4B-8c 最近一条保留');
    ok(!rows.some((r) => r.taskId === 't0'), 'C4B-8d 最旧的被淘汰');
  }

  // 门路由
  {
    const port = createEndReceiptPort(db);
    const stubPairing = {
      requestPair: () => ({ ok: false as const, reason: 'too_many_pending' }),
      pairStatus: () => ({ state: 'pending' }),
      verify: () => ({ ok: true as const, terminal: { terminalId: 'ear-1', capabilities: ['task_request'] } }),
    };
    const deps = { nodeName: () => '本机', agentVersion: '0.1', cardUrl: null, listDevices: () => [], pairing: stubPairing };
    const list = handleInboundRequest({
      method: 'GET', path: INBOUND_RECEIPTS_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
    }, { ...deps, receipts: port });
    eq(list.status, 200, 'C4B-9 门 GET /api/v1/receipts 可达');
    ok(Array.isArray((list.body as { receipts?: unknown[] }).receipts), 'C4B-10 回执列表形状');
    const ack = handleInboundRequest({
      method: 'POST', path: `${INBOUND_RECEIPT_ACK_PREFIX}${r2}/ack`, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
    }, { ...deps, receipts: port });
    eq(ack.status, 200, 'C4B-11 门 ack 可达（方案契约 /ack）');
    const r4 = appendEndReceipt(db, { terminalId: 'ear-1', taskId: 't4', state: 'done', text: '兼容', haptic });
    const ackBare = handleInboundRequest({
      method: 'POST', path: `${INBOUND_RECEIPT_ACK_PREFIX}${r4}`, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
    }, { ...deps, receipts: port });
    eq(ackBare.status, 200, 'C4B-11b 短形式（无 /ack）仍兼容');
    const noPort = handleInboundRequest({
      method: 'GET', path: INBOUND_RECEIPTS_PATH, headers: { authorization: 'Bearer k.s' }, remoteAddress: '192.168.1.5',
    }, deps);
    eq(noPort.status, 404, 'C4B-12 门里没装回执端口 ⇒ 404（不假装收下）');
  }

  // 投递：端目标写入回执；桌面口播缺省不念
  {
    const appended: Array<{ state: string; text: string }> = [];
    const out = await deliverReceipt({
      ends: [{ terminalId: 'ear-1', channels: ['voice'], lastSeenAt: Date.now(), approved: true }],
      nowMs: Date.now(), title: '周报', status: 'completed', summary: '已整理三段',
      appendReceipt: (r) => appended.push({ state: r.state, text: r.text }),
    });
    eq(out.target, 'terminal', 'C4B-13 有在线端 ⇒ 投端');
    eq(out.spoken, false, 'C4B-14 端目标不谎称已出声');
    eq(appended.length, 1, 'C4B-15 ★端回执真入队（有据可拉）');
    eq(appended[0]?.state, 'done', 'C4B-16 三态取同一张表：completed ⇒ done');
    // M-4：多端同时在线时各拉各的（不是只给最近那个端）
    {
      const appended2: Array<{ terminalId: string }> = [];
      const out2 = await deliverReceipt({
        ends: [
          { terminalId: 'ear-1', channels: ['voice'], lastSeenAt: Date.now(), approved: true },
          { terminalId: 'phone-1', channels: ['voice', 'display'], lastSeenAt: Date.now(), approved: true },
        ],
        nowMs: Date.now(), title: '周报', status: 'completed', summary: '已整理三段',
        appendReceipt: (r) => appended2.push({ terminalId: r.terminalId }),
      });
      eq(out2.target, 'terminal', 'C4B-16b 多端 ⇒ 仍投端');
      eq(appended2.length, 2, 'C4B-16c ★每个可投端各入队一条回执（手机/耳机各拉各的）');
    }

    let synthCalled = 0;
    const desk = await deliverReceipt({
      ends: [], nowMs: Date.now(), title: '周报', status: 'completed', summary: '已整理三段',
      synth: async () => { synthCalled++; return true; }, speakDesktop: false,
    });
    eq(desk.target, 'desktop', 'C4B-17 无端 ⇒ 桌面兜底');
    eq([desk.spoken, desk.reason], [false, 'desktop_speak_disabled'], 'C4B-18 ★缺省不念（行为零变化）');
    eq(synthCalled, 0, 'C4B-19 缺省不调用合成器');
    const desk2 = await deliverReceipt({
      ends: [], nowMs: Date.now(), title: '周报', status: 'completed', summary: '已整理三段',
      synth: async () => true, speakDesktop: true,
    });
    eq(desk2.spoken, true, 'C4B-20 显式开 speaks 才真出声');
  }

  // 生产接线锚点
  {
    const settings = readCode('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
    const index = readCode('apps/worker-ant-desktop/src/main/index.ts');
    const gate = readCode('apps/worker-ant-desktop/src/main/core/inbound-gate.ts');
    const shell = readCode('apps/worker-ant-desktop/src/main/core/pwa-shell.ts');
    ok(/presence\.route/.test(settings) && /presence\.speak_desktop/.test(settings), 'C4B-21 两个开关登记进 BOOL_SETTING_KEYS');
    ok(/readBoolSetting\(db!, 'presence\.route'\)/.test(index), 'C4B-22 ★main 读设置（不再只认 env）');
    ok(/appendEndReceipt/.test(index) && /receipts:/.test(index), 'C4B-23 main 注入回执端口 + 写入');
    ok(/INBOUND_RECEIPTS_PATH/.test(gate), 'C4B-24 门有回执路由常量');
    ok(/\/api\/v1\/intent\/approve/.test(shell), 'C4B-25 手机批准走 intent/approve（带码）');
    ok(/\/api\/v1\/receipts/.test(shell) && /\/ack/.test(shell), 'C4B-26 ★PWA 真消费回执（拉取 + ack，不只是端点）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C5 · 端参与派活（60s TTL / 配额 / 回落 / 端不是节点）
// ══════════════════════════════════════════════════════════════════════════════
function sectionC5(): void {
  console.log('\n【C5】端参与派活（可派判据 / 60s TTL / 配额 / 超时回落）');

  const now = Date.now();
  const baseEnd = {
    terminalId: 'ear-1', kind: 'earbuds', channels: ['voice', 'haptic'],
    lastSeenAt: now, approved: true, capabilities: ['end_action'],
  };
  ok(isEndDispatchable(baseEnd, now), 'C5-1 已批准+在线+有通道+end_action ⇒ 可派');
  ok(!isEndDispatchable({ ...baseEnd, approved: false }, now), 'C5-2 未批准 ⇒ 不可派');
  ok(!isEndDispatchable({ ...baseEnd, lastSeenAt: now - 10 * 60_000 }, now), 'C5-3 掉线 ⇒ 不可派');
  ok(!isEndDispatchable({ ...baseEnd, capabilities: ['intent_control'] }, now), 'C5-4 没授 end_action ⇒ 不可派');
  {
    const ring = { terminalId: 'ring-1', kind: 'ring', channels: ['haptic'], lastSeenAt: now, approved: true, capabilities: ['end_action'] };
    ok(isEndDispatchable(ring, now), 'C5-4b 只有震动的端也可派');
    const db = makeDb();
    const d = dispatchEndAction(db, { ends: [ring], nowMs: now, action: { kind: 'capture', payload: { prompt: '记一下' } } });
    ok(d.ok, 'C5-4c ★只有 haptic 的戒指也能接到派活（路由会换通道）');
  }

  {
    const db = makeDb();
    const d = dispatchEndAction(db, { ends: [baseEnd], nowMs: now, action: { kind: 'capture', payload: { prompt: '记一下：周五交周报' } } });
    ok(d.ok, 'C5-5 有可用端 ⇒ 派活成功', JSON.stringify(d));
    if (d.ok) {
      const row = db.prepare('SELECT status, expires_at FROM wa_end_actions WHERE id = ?').get(d.actionId) as { status?: string; expires_at?: string };
      eq(row.status, 'pending', 'C5-6 落 pending');
      const ttl = Date.parse(String(row.expires_at).replace(' ', 'T') + 'Z') - now;
      ok(ttl > 55_000 && ttl <= 61_000, 'C5-7 ★TTL ≈60s', String(ttl));
    }
  }

  // 配额：同一端第 4 件 ⇒ quota
  {
    const db = makeDb();
    let okCount = 0;
    for (let i = 0; i < 3; i++) {
      const r = dispatchEndAction(db, { ends: [baseEnd], nowMs: now, action: { kind: 'capture', payload: { prompt: `记${i}` } } });
      if (r.ok) okCount++;
    }
    eq(okCount, 3, 'C5-8 单端 3 件在途');
    const q = dispatchEndAction(db, { ends: [baseEnd], nowMs: now, action: { kind: 'capture', payload: { prompt: '第四件' } } });
    ok(!q.ok && q.reason === 'quota', 'C5-9 ★第四件 ⇒ quota（不打满本机）');
  }

  // 拉取 / 回报 / 归属
  {
    const db = makeDb();
    const d = dispatchEndAction(db, { ends: [baseEnd], nowMs: now, action: { kind: 'capture', payload: { prompt: '记一下' } } });
    ok(d.ok, 'C5-10 派活');
    if (d.ok) {
      const port = createEndActionPort(db);
      const claimed = port.claim('ear-1', ['end_action'], now);
      eq(claimed.status, 200, 'C5-11 端可拉取');
      const actions = (claimed.body as { actions?: Array<{ id: string }> }).actions ?? [];
      eq(actions.length, 1, 'C5-12 拉到 1 件');
      const other = port.claim('phone-9', ['end_action'], now);
      eq(((other.body as { actions?: unknown[] }).actions ?? []).length, 0, 'C5-13 别端拉不到');
      const done = port.complete('ear-1', ['end_action'], actions[0]!.id, { ok: true, text: '记好了' });
      eq(done.status, 200, 'C5-14 端回报成功');
      const again = port.complete('ear-1', ['end_action'], actions[0]!.id, { ok: true });
      eq(again.status, 409, 'C5-15 二次回报 ⇒ 409');
      const wrongEnd = port.complete('phone-9', ['end_action'], actions[0]!.id, { ok: true });
      eq(wrongEnd.status, 404, 'C5-16 别端回报 ⇒ 404');
    }
  }

  // 超时：只记 end_no_response，不静默丢
  {
    const db = makeDb();
    const d = dispatchEndAction(db, { ends: [baseEnd], nowMs: now, action: { kind: 'capture', payload: { prompt: '会超时' } } });
    ok(d.ok, 'C5-17 派活');
    db.prepare("UPDATE wa_end_actions SET expires_at = datetime('now','-1 minute')").run();
    const expired = reapEndActions(db, now);
    eq(expired.length, 1, 'C5-18 超时被收割');
    eq(expired[0]?.reason, 'end_no_response', 'C5-19 ★如实「端未应答」');
    const row = db.prepare('SELECT status, result_json FROM wa_end_actions').get() as { status?: string; result_json?: string };
    eq(row.status, 'expired', 'C5-20 落 expired');
    ok(String(row.result_json).includes('end_no_response'), 'C5-21 原因可回读');
  }

  // 生产接线锚点 + 边界
  {
    const settings = readCode('apps/worker-ant-desktop/src/main/core/settings-bool.ts');
    const gate = readCode('apps/worker-ant-desktop/src/main/core/inbound-gate.ts');
    const index = readCode('apps/worker-ant-desktop/src/main/index.ts');
    const jobs = readCode('apps/worker-ant-desktop/src/main/core/jobs/index.ts');
    const dispatch = readCode('apps/worker-ant-desktop/src/main/core/end-dispatch.ts');
    ok(/end\.dispatch/.test(settings), 'C5-22 `end.dispatch` 开关登记');
    ok(/INBOUND_END_ACTIONS_PATH/.test(gate), 'C5-23 门有端动作拉取路');
    ok(/dispatchEndAction\(/.test(index), 'C5-24 ★main/index.ts 真接派活（语音“记一下”）');
    ok(/end-action-reaper/.test(jobs), 'C5-25 后台作业收割超时');
    ok(!/INSERT INTO wa_tasks/.test(dispatch), 'C5-26 ★端动作不建子任务（端不是节点）');
    ok(/route\.reversible\s*&&\s*isCapturePrompt\(route\.prompt\)/.test(index), 'C5-27 ★不可逆话语不派端（先走草稿 + 确认）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C6 · 成果形态化交付（屏无路径 / 耳 ≤80 / 账本完整）
// ══════════════════════════════════════════════════════════════════════════════
function sectionC6(): void {
  console.log('\n【C6】成果形态化交付（同源剪裁）');

  const summary = '周报已整理：三段结构，详见 data/attachments/20261201/week.md；下一步比价。';
  const ear = shapeFor('ear', summary);
  const screen = shapeFor('screen', summary);
  const ledger = shapeFor('ledger', summary);
  ok(ear.length <= SHAPE_EAR_MAX_CHARS, 'C6-1 ★耳形态 ≤80 字', String(ear.length));
  ok(!/attachments\//.test(screen), 'C6-2 ★屏形态不含文件路径', screen);
  ok(!/attachments\//.test(ear), 'C6-3 耳形态同样去路径');
  ok(ledger.length >= screen.length, 'C6-4 账本比屏长（同源，只是剪得少）');

  const block = buildSummaryBlock({ name: '周报.md', snippet: '详见 data/attachments/20261201/week.md' });
  ok(!/attachments\//.test(block), 'C6-5 ★IM 成果摘要不含文件路径（屏形态）');

  // 生产接线锚点
  {
    const reply = readCode('apps/worker-ant-desktop/src/main/core/im-reply.ts');
    const deliver = readCode('apps/worker-ant-desktop/src/main/core/presence-deliver.ts');
    ok(/shapeFor\('screen'/.test(reply), 'C6-6 ★IM 成果摘要走屏形态（shapeFor screen）');
    ok(/shapeFor\('ear'/.test(deliver), 'C6-7 ★回执/口播走耳形态（shapeFor ear）');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// C7 · IM 语音直通短意图
// ══════════════════════════════════════════════════════════════════════════════
function sectionC7(): void {
  console.log('\n【C7】IM 语音直通短意图');

  const router = readCode('apps/worker-ant-desktop/src/main/services/im-router.ts');
  const ipc = readCode('apps/worker-ant-desktop/src/main/ipc/im.ipc.ts');
  const index = readCode('apps/worker-ant-desktop/src/main/index.ts');
  ok(/classifyVoiceUtterance/.test(router), 'C7-1 ★IM 路由接短意图分类器（语音先判意图）');
  ok(/transcribeAudio/.test(router) && /transcribe_failed|没听清/.test(router), 'C7-2 ★转写失败如实说（不假装语音没内容）');
  ok(/handleCreateTask\(/.test(router), 'C7-3 可逆语音走既有建单路（不另写一套）');
  ok(/initImIpc\([\s\S]{0,400}transcribeAudio/.test(index), 'C7-4 ★生产给 IM 注入转写器');
  ok(/'voice'|'audio'|'3'/.test(router), 'C7-5 只对语音件生效（图片/文件行为不变）');
}

async function main(): Promise<void> {
  await sectionC1();
  sectionC2();
  sectionC3();
  await sectionC4a();
  await sectionC4b();
  sectionC5();
  sectionC6();
  sectionC7();
  console.log(`\n[rr_zx_20261201_4] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main();

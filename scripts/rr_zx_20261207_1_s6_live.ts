/**
 * rr_zx_20261207_1_s6_live —— S6「工具返回入口即折」的 **live 入口**定点回归。
 *
 * 与 `rr_zx_20261207_1_s6.ts` 的分工：
 *   · 那个验的是**纯折叠器 + 落盘/取回 + 常量单源**（`foldToolResultAtEntry`、`context-payloads`）；
 *   · 本文件验的是**live 那一刀**：`finalizeToolFace` 出口接上的 `wrapToolsWithEntryFold`——
 *     工具 execute 返回的字符串在进入上下文之前按三态闸（`off`/`shadow`/`on`，缺省 `shadow`）处理。
 *
 * 断言口径（逐条可判）：
 *   1. 缺省 `shadow`：模型看到的**逐字不变**（返回原文），但账上 `folded/foldedChars` 真增；
 *   2. `off`：连包装都不做（同一工具对象返回、无回取工具）；
 *   3. `on`：真替换为折叠文本（带 `ctx:<handle>`），并注册 `retrieve_context_payload` 且**原文可逐字取回**；
 *   4. 约束类（含「验收判据」）在 `on` 下**直通原文**（不折证据）；
 *   5. 非字符串结果（结构化返回）原样透传；
 *   6. `retrieve_*` 回取工具自身不再入口折（回的就是原文证据）。
 *
 * 跑法：`apps/worker-ant-desktop/node_modules/.bin/tsx scripts/rr_zx_20261207_1_s6_live.ts`
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {
  entryFoldStatsOf,
  wrapToolsWithEntryFold,
} from '../apps/worker-ant-desktop/src/main/core/entry-fold-run.js';
import { readEntryFoldMode } from '../apps/worker-ant-desktop/src/main/core/entry-fold-wire.js';
import { CONTEXT_PAYLOAD_HANDLE_PREFIX } from '../apps/worker-ant-desktop/src/main/core/context-payloads.js';

const nodeRequire = createRequire(__filename);
const { DatabaseSync } = nodeRequire('node:sqlite') as {
  DatabaseSync: new (p?: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...a: unknown[]): unknown;
      get(...a: unknown[]): unknown;
    };
  };
};

type AnyDb = InstanceType<typeof DatabaseSync>;

let pass = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail = ''): void => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${detail ? `  [${detail}]` : ''}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}${detail ? `  [${detail}]` : ''}`);
  }
};
const log = (s: string): void => console.log(`\n${s}`);

/** 造一个最小 Tool（本 rr 只用 execute 与对象展开，不需要真 schema）。 */
const mkTool = (fn: () => unknown): Record<string, unknown> => ({
  description: 'rr-s6-live fixture',
  parameters: { type: 'object', properties: {} },
  execute: async () => fn(),
});

const setMode = (db: AnyDb, mode: string): void => {
  db.prepare('INSERT OR REPLACE INTO wa_settings (key, value) VALUES (?, ?)').run('engine.entry_fold', mode);
};
const readEntryFoldAccount = (db: AnyDb): Record<string, unknown> | null => {
  const row = db.prepare('SELECT context_json FROM wa_tasks WHERE id = ?').get('t-s6-live') as
    | { context_json?: string }
    | undefined;
  try {
    return JSON.parse(row?.context_json ?? '{}').entry_fold ?? null;
  } catch {
    return null;
  }
};

async function main(): Promise<void> {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE wa_settings (key TEXT PRIMARY KEY, value TEXT)');
  db.exec('CREATE TABLE wa_tasks (id TEXT PRIMARY KEY, context_json TEXT)');
  db.exec("INSERT INTO wa_tasks (id, context_json) VALUES ('t-s6-live', '{}')");

  // ── T1 缺省 shadow：只记账、逐字不变 ───────────────────────────────────────
  log('T1 缺省 shadow：模型输入逐字不变，账上真增');
  ok(readEntryFoldMode(db as never) === 'shadow', 'T1-1 缺行 / 未设置 ⇒ 缺省 shadow');
  const rawBig = 'a'.repeat(1601);
  const tools = { big: mkTool(() => rawBig) };
  const shadowFace = wrapToolsWithEntryFold({ ...tools }, { db: db as never, taskId: 't-s6-live' });
  ok(shadowFace !== tools || 'big' in shadowFace, 'T1-2 已装配（返回工具面）');
  const shadowOut = await (shadowFace as Record<string, { execute: (a: unknown) => Promise<unknown> }>).big!.execute({});
  ok(shadowOut === rawBig && String(shadowOut).length === 1601, 'T1-3 shadow 返回原文（1601 字，逐字不变）', String(String(shadowOut).length));
  const s1 = entryFoldStatsOf(shadowFace);
  ok(s1.mode === 'shadow', 'T1-4 账 mode = shadow', s1.mode);
  ok(s1.toolMessages === 1 && s1.folded === 1 && s1.foldedChars > 0 && s1.applied === 0,
    'T1-5 账 toolMessages=1 / folded=1 / applied=0', JSON.stringify(s1));
  const acc1 = readEntryFoldAccount(db);
  ok(acc1 !== null && Number(acc1.folded) === 1 && Number(acc1.foldedChars) > 0,
    'T1-6 影子账已落 context_json.entry_fold（灰度依据留痕）', JSON.stringify(acc1));

  // ── T2 off：连包装都不做 ──────────────────────────────────────────────────
  log('T2 off：同一工具对象、无回取工具');
  setMode(db, 'off');
  ok(readEntryFoldMode(db as never) === 'off', 'T2-1 读到 off');
  const offFace = wrapToolsWithEntryFold(tools, { db: db as never, taskId: 't-s6-live' });
  ok(Object.is(offFace, tools), 'T2-2 off ⇒ 原样返回同一对象');
  ok(!('retrieve_context_payload' in (offFace as object)), 'T2-3 off ⇒ 不注册 retrieve_context_payload');

  // ── T3 on：真替换 + 句柄回取率 100% ──────────────────────────────────────
  log('T3 on：折叠文本带 ctx:<handle>，retrieve_context_payload 原文逐字取回');
  setMode(db, 'on');
  const onFace = wrapToolsWithEntryFold({ ...tools }, { db: db as never, taskId: 't-s6-live' }) as unknown as Record<
    string,
    { execute: (a: unknown) => Promise<unknown> }
  >;
  ok('retrieve_context_payload' in onFace, 'T3-1 on ⇒ 注册 retrieve_context_payload');
  const onOut = String(await onFace.big!.execute({}));
  ok(onOut.length < rawBig.length, 'T3-2 on ⇒ 返回折叠文本（更短）', `${rawBig.length}→${onOut.length}`);
  ok(onOut.includes(CONTEXT_PAYLOAD_HANDLE_PREFIX), 'T3-3 折叠文本带 ctx: 句柄前缀');
  const handleMatch = onOut.match(/ctx:([A-Za-z0-9_-]+)/);
  const handle = handleMatch?.[1] ?? '';
  ok(handle.length > 0, 'T3-4 能从折叠文本抽出 handle', handle);
  const retrieved = JSON.parse(String(await onFace.retrieve_context_payload!.execute({ handle }))) as {
    text?: string;
    totalChars?: number;
  };
  ok(retrieved.text === rawBig, 'T3-5 context:retrieve 取回原文逐字相等', `totalChars=${retrieved.totalChars}`);
  const s3 = entryFoldStatsOf(onFace);
  ok(s3.applied === 1 && s3.folded === 1, 'T3-6 on 账 applied=1（真替换）', JSON.stringify(s3));

  // ── T4 约束类直通（on 下也不折证据）───────────────────────────────────────
  log('T4 约束类直通：含「验收判据」的 3000 字样本在 on 下原样返回');
  const constraintRaw = `${'b'.repeat(3000)} 验收判据：不得删改`;
  const cFace = wrapToolsWithEntryFold(
    { c: mkTool(() => constraintRaw) },
    { db: db as never, taskId: 't-s6-live' },
  ) as unknown as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
  const cOut = await cFace.c!.execute({});
  ok(cOut === constraintRaw, 'T4-1 约束类同引用/逐字直通（不折）');

  // ── T5 非字符串结果原样透传 ───────────────────────────────────────────────
  log('T5 非字符串（结构化返回）原样透传');
  const obj = { ok: true, items: [1, 2, 3] };
  const oFace = wrapToolsWithEntryFold(
    { o: mkTool(() => obj) },
    { db: db as never, taskId: 't-s6-live' },
  ) as unknown as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
  const oOut = await oFace.o!.execute({});
  ok(oOut === obj, 'T5-1 结构化返回同一对象透传（不折）');

  // ── T6 回取工具自身不入口折 ───────────────────────────────────────────────
  log('T6 retrieve_* 自身不再入口折');
  const retRaw = 'r'.repeat(2000);
  const rFace = wrapToolsWithEntryFold(
    { retrieve_tool_output: mkTool(() => retRaw) },
    { db: db as never, taskId: 't-s6-live' },
  ) as unknown as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
  ok((await rFace.retrieve_tool_output!.execute({})) === retRaw, 'T6-1 retrieve_tool_output 原样返回（2000 字不折）');

  // ── T7 接线：生产出口真接上了入口折叠 ─────────────────────────────────────
  log('T7 接线：finalizeToolFace（buildTools 唯一出口）调用 wrapToolsWithEntryFold');
  const wireSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/worker-ant-desktop/src/main/core/tool-result-fold-wire.ts'),
    'utf-8',
  );
  ok(wireSrc.includes('wrapToolsWithEntryFold(foldedFace'), 'T7-1 finalizeToolFace 出口已接入口折叠');
  ok(wireSrc.includes("readToolFoldMode(opts.db, opts.taskId)"), 'T7-2 既有 tool_result_fold 三态闸仍在（两层串行、互不覆盖）');
}

main().then(() => {
  log(`结果：${pass} 通过 / ${fails.length} 失败`);
  if (fails.length) {
    console.log('失败项：');
    for (const f of fails) console.log(`  - ${f}`);
    process.exit(1);
  }
  process.exit(0);
}).catch((err) => {
  console.error('rr 运行异常：', err);
  process.exit(1);
});

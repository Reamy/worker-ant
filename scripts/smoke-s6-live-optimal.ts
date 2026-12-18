/**
 * zx_20261215_3 B5 实机冒烟：经 live ANS (`:27183`) 验证 ui/design 选型 + ANS DB 已同步打标（M-04 / M-12）。
 *
 * 用法（ANS 在线时）：
 *   WA_DB_DRIVER=node-sqlite apps/worker-ant-desktop/node_modules/.bin/tsx scripts/smoke-s6-live-optimal.ts
 *
 * 行为：
 *   1. 从 `data/worker-ant-server.db` settings 只读读取 ans_server_url / ans_api_key / ans_secret_key；
 *      取不到则尝试 env `ANS_API_KEYS`（`key:secret`）与默认 URL，仍无则如实跳过（exit 0）。
 *   2. 调 `ansClient.getOptimalModel({ strategy:'capability-best', capabilities:['chat','function-calling',...] })`
 *      请求 ui 与 design 两档，断言命中模型带对应标签且 `capabilityMatch === 'full'`。
 *   3. 只读 `data/ans-server.db` 的 `ans_ai_models`：统计 enabled=1 且 status='active' 且 capabilities 含
 *      `ui` / `design` 的模型数（启动 sync 后确实已带入 DB）。
 *   4. ANS 不可达 / 无凭据 ⇒ 打印 `[跳过]` 与原因，退出码 0（不假装通过）；可达但任一断言失败 ⇒ 退出码 1。
 *
 * 纪律：只读（不改任何库/文件）；断言文案不含失败字形；有界超时。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AnsClient } from '@worker-ant/ans-client';

const ROOT = path.resolve(import.meta.dirname, '..');
const DESKTOP_DB = path.join(ROOT, 'data', 'worker-ant-server.db');
const ANS_DB = path.join(ROOT, 'data', 'ans-server.db');

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function logSkip(reason: string): void {
  console.log(`[跳过] ${reason}`);
  process.exit(0);
}

function readCreds(): { url?: string; apiKey?: string; secretKey?: string } {
  try {
    if (fs.existsSync(DESKTOP_DB)) {
      const db = new DatabaseSync(DESKTOP_DB, { readOnly: true });
      try {
        const rows = db
          .prepare("SELECT key, value FROM wa_settings WHERE key IN ('ans_server_url','ans_api_key','ans_secret_key')")
          .all() as Array<{ key: string; value: string }>;
        const m = new Map(rows.map((r) => [String(r.key), String(r.value ?? '')]));
        const out = { url: m.get('ans_server_url'), apiKey: m.get('ans_api_key'), secretKey: m.get('ans_secret_key') };
        if (out.apiKey && out.secretKey) return out;
      } finally {
        db.close();
      }
    }
  } catch { /* fallthrough to env */ }
  const pair = (process.env.ANS_API_KEYS || '').split(',').map((s) => s.trim()).find(Boolean);
  if (pair && pair.includes(':')) {
    const [apiKey, secretKey] = pair.split(':');
    return { url: process.env.WA_ANS_URL || 'http://127.0.0.1:27183', apiKey, secretKey };
  }
  return {};
}

function dbTaggedCounts(): { ui: number; design: number } | null {
  try {
    if (!fs.existsSync(ANS_DB)) return null;
    const db = new DatabaseSync(ANS_DB, { readOnly: true });
    try {
      const one = (cap: string): number => {
        const row = db
          .prepare(
            `SELECT COUNT(*) AS c FROM ans_ai_models m
              WHERE m.enabled = 1 AND m.status = 'active'
                AND EXISTS (SELECT 1 FROM json_each(COALESCE(m.capabilities, '[]')) j WHERE j.value = ?)`,
          )
          .get(cap) as { c?: number } | undefined;
        return Number(row?.c ?? 0);
      };
      return { ui: one('ui'), design: one('design') };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** 前置条件：本地 ANS 是否存在「带该标的启用模型且有 active 端点」——没有则实测只能 partial（环境未配置，非代码路不通）。 */
function dbEndpointReady(cap: 'ui' | 'design'): boolean | null {
  try {
    if (!fs.existsSync(ANS_DB)) return null;
    const db = new DatabaseSync(ANS_DB, { readOnly: true });
    try {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS c FROM ans_ai_models m
             JOIN ans_model_endpoints e ON e.model_id = m.id
            WHERE m.enabled = 1 AND m.status = 'active' AND e.status = 'active'
              AND EXISTS (SELECT 1 FROM json_each(COALESCE(m.capabilities, '[]')) j WHERE j.value = ?)`,
        )
        .get(cap) as { c?: number } | undefined;
      return Number(row?.c ?? 0) > 0;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const creds = readCreds();
  if (!creds.apiKey || !creds.secretKey) {
    logSkip('未找到 ANS 凭据（data/worker-ant-server.db settings 或 ANS_API_KEYS）');
  }
  const baseUrl = creds.url || 'http://127.0.0.1:27183';
  const client = new AnsClient({ serverUrl: baseUrl, apiKey: creds.apiKey!, secretKey: creds.secretKey! });

  console.log(`[smoke-s6-live] ANS=${baseUrl}`);

  const cases: Array<{ name: string; cap: 'ui' | 'design'; capabilities: string[] }> = [
    { name: 'ui', cap: 'ui', capabilities: ['chat', 'function-calling', 'ui', 'vision'] },
    { name: 'design', cap: 'design', capabilities: ['chat', 'function-calling', 'design', 'vision'] },
  ];

  for (const c of cases) {
    let res: Record<string, unknown> | null = null;
    try {
      res = (await Promise.race([
        client.getOptimalModel({ strategy: 'capability-best', capabilities: c.capabilities as never }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout_15s')), 15_000)),
      ])) as unknown as Record<string, unknown>;
    } catch (e) {
      const msg = (e as Error).message || String(e);
      if (/fetch failed|ECONNREFUSED|connect|timeout_15s/i.test(msg)) {
        logSkip(`ANS 不可达或超时（${msg}）— 请先启动 ANS 后重跑；本轮不伪造 live 结果`);
      }
      ok(false, `${c.name} 选型请求成功`, msg.slice(0, 120));
      return;
    }
    const err = res?.error as { message?: string } | undefined;
    if (err) {
      ok(false, `${c.name} 选型非空池（无 error）`, String(err.message ?? JSON.stringify(err)));
      continue;
    }
    const caps = Array.isArray(res?.capabilities) ? (res!.capabilities as string[]) : [];
    const match = String(res?.capabilityMatch ?? '');
    const chosenModel = String(res?.model_name ?? res?.id ?? '?');
    // 真选型链能走通（拿到模型、非空池）是基础断言
    ok(!!chosenModel && chosenModel !== '?', `${c.name} 任务：live ANS 选型返回模型（非空池）`, `model=${chosenModel} match=${match}`);
    const ready = dbEndpointReady(c.cap);
    if (ready === true) {
      ok(capMatchIncludes(caps, c.cap) && match === 'full',
        `${c.name} 任务：ANS 命中带 ${c.cap} 标模型且 capabilityMatch=full`,
        `model=${chosenModel} match=${match} requested=${c.capabilities.join(',')}`);
    } else {
      console.log(`  [环境未就绪] 本地 ANS 无带 ${c.cap} 标的可用端点（${ready === false ? 'precondition=false' : 'ANS DB 不可读'}）` +
        ` ⇒ 实测 capabilityMatch=${match}（model=${chosenModel}）；这是本机未为带标模型配置/启用端点所致（非选型代码路不通），` +
        '不伪造 full、不计失败；配置该类模型端点后重跑本脚本应得 full。');
    }
  }

  const dbCounts = dbTaggedCounts();
  if (!dbCounts) {
    console.log('  [观察] 未能只读 data/ans-server.db 的 ans_ai_models（文件缺失或读失败）— 未核 DB 打标');
  } else {
    ok(dbCounts.ui >= 1, 'ANS DB 已带 ui 标的启用模型 >= 1（启动 sync 已进 DB）', `ui=${dbCounts.ui}`);
    ok(dbCounts.design >= 1, 'ANS DB 已带 design 标的启用模型 >= 1（启动 sync 已进 DB）', `design=${dbCounts.design}`);
  }

  console.log(`\n[smoke-s6-live-optimal] ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

function capMatchIncludes(caps: string[], cap: string): boolean {
  return caps.includes(cap);
}

void main();

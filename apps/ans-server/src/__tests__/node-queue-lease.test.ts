/**
 * zx_20261129_3 A6「约」：中转队列的**优先级 / 容量准入 / 租约回收 / 积压择机**判据。
 *
 * 为什么在 ans-server vitest 而不在 rr：
 *   - 这些判据读的是 `ans_node_requests` 的状态机与 `ans_nodes` 的心跳快照，必须在**生产建表 + 真 HMAC**下验；
 *   - 桌面 rr 里造一个"等价"的队列证明的是自造物（承 team-routes.test.ts 的理由）。
 *
 * 身份用 `ApiKeyManager.createApiKey(name, ['node:<id>'])` 真发钥匙；节点行直接落库（注册路由另有其测）。
 * 所有时刻都走 SQLite `datetime('now')`（UTC），不依赖真实墙钟差值——过期用显式回填过去时刻造。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { Elysia } from 'elysia';
import { initDatabase } from '../db/schema.js';
import { ApiKeyManager, hmacAuth } from '../utils/security.js';
import { nodesRoutes } from '../routes/nodes.js';
import { handleRouteError } from '../utils/error-handler.js';
import { createHmacSignature } from '@worker-ant/ans-client';

type Handle = { handle(r: Request): Response | Promise<Response> };
type Cred = { apiKey: string; secret: string };

describe('zx_20261129_3 A 组 中转队列租约', () => {
  let db: Database.Database;
  let app: Handle;
  let km: ApiKeyManager;
  let workerA: Cred;
  let workerB: Cred;
  let requester: Cred;

  const NODE_A = 'n-a';
  const NODE_B = 'n-b';
  const NODE_REQ = 'n-req';

  beforeAll(() => {
    db = initDatabase(':memory:');
    km = new ApiKeyManager(db);
    workerA = km.createApiKey('node-a', [`node:${NODE_A}`]);
    workerB = km.createApiKey('node-b', [`node:${NODE_B}`]);
    requester = km.createApiKey('requester', [`node:${NODE_REQ}`]);
    app = new Elysia().onError(handleRouteError).use(hmacAuth(db)).use(nodesRoutes(db)) as unknown as Handle;

    addNode(NODE_A, workerA.apiKey, 'worker');
    addNode(NODE_B, workerB.apiKey, 'worker');
    // zx_20261220_3 S3：primary 现在有层内偏好（×1.1）；请求方只需能派发（observer canDispatch=true），
    //   不作为可承接派单的候选（否则它会因 primary 偏好抢走本组里 A/B 之间的积压择机对照）。
    addNode(NODE_REQ, requester.apiKey, 'observer');
  });

  afterAll(() => {
    db.close();
  });

  function addNode(nodeId: string, apiKey: string, role: string, freeSlots = 5): void {
    db.prepare(
      `INSERT INTO ans_nodes
         (id, node_id, name, api_key_prefix, resource_group, platform, role, weight, participate,
          capabilities_json, card_json, status_json, last_seen_at, status)
       VALUES (?, ?, ?, ?, ?, 'darwin', ?, 1, 1, '[]', ?, ?, datetime('now'), 'active')`,
    ).run(
      `id-${nodeId}`,
      nodeId,
      nodeId,
      apiKey.slice(0, 8),
      `node:${nodeId}`,
      role,
      JSON.stringify({ name: nodeId, node_id: nodeId, platform: 'darwin', categories: ['text'] }),
      JSON.stringify({ free_slots: freeSlots, capacity_free_ratio: 1 }),
    );
  }

  beforeEach(() => {
    resetQueue();
  });

  const headers = (cred: Cred, bodyText = ''): Record<string, string> => {
    const ts = String(Date.now());
    return {
      'content-type': 'application/json',
      'x-api-key': cred.apiKey,
      'x-timestamp': ts,
      'x-signature': createHmacSignature(cred.secret, ts, bodyText),
    };
  };

  async function call(
    method: string,
    path: string,
    cred: Cred,
    body?: unknown,
  ): Promise<{ status: number; json: any }> {
    const text = body === undefined ? '' : JSON.stringify(body);
    const res = await app.handle(
      new Request(`http://localhost${path}`, { method, headers: headers(cred, text), body: text || undefined }),
    );
    return { status: res.status, json: await res.json() };
  }

  function insertPending(id: string, category: string, priority: number): void {
    db.prepare(
      `INSERT INTO ans_node_requests (id, category, payload_json, requester_key_prefix, status, priority)
       VALUES (?, ?, '{}', 'req00000', 'pending', ?)`,
    ).run(id, category, priority);
  }

  /** 每条用例从空队列出发——上一例的 pending/assigned 不得改变本例如的认领顺序（承 rr 隔离纪律）。 */
  function resetQueue(freeSlotsA = 5): void {
    db.prepare('DELETE FROM ans_node_requests').run();
    db.prepare('UPDATE ans_nodes SET status_json = ? WHERE node_id = ?').run(
      JSON.stringify({ free_slots: freeSlotsA, capacity_free_ratio: 1 }),
      NODE_A,
    );
  }

  it('按优先级认领：高优先级先返回（同一把尺）', async () => {
    insertPending('p-low', 'text', 0);
    insertPending('p-high', 'text', 9);
    const r = await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    expect(r.status).toBe(200);
    const ids = (r.json.data as Array<{ id: string }>).map((x) => x.id);
    expect(ids).toEqual(['p-high', 'p-low']);
  });

  it('容量准入：free_slots=1 时一次只认领 1 条，其余留 pending', async () => {
    // 本例如容量=1（队列由 beforeEach 清空）
    db.prepare('UPDATE ans_nodes SET status_json = ? WHERE node_id = ?').run(JSON.stringify({ free_slots: 1 }), NODE_A);
    insertPending('c-1', 'text', 0);
    insertPending('c-2', 'text', 0);
    insertPending('c-3', 'text', 0);
    await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    const assigned = db
      .prepare("SELECT COUNT(*) AS c FROM ans_node_requests WHERE status='assigned' AND target_node_id = ?")
      .get(NODE_A) as { c: number };
    const pending = db
      .prepare("SELECT COUNT(*) AS c FROM ans_node_requests WHERE status='pending' AND id IN ('c-1','c-2','c-3')")
      .get() as { c: number };
    // 正面断言：从 0 变 1，且不多取
    expect(assigned.c).toBe(1);
    expect(pending.c).toBe(2);
  });

  it('租约过期：惰性回收为 error(lease_expired)，attempts=1', async () => {
    insertPending('lease-1', 'text', 0);
    await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    // 显式把租约推到过去（不依赖墙钟差值）
    db.prepare("UPDATE ans_node_requests SET lease_expires_at = datetime('now','-1 hour') WHERE id = 'lease-1'").run();
    const r = await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    expect(r.status).toBe(200);
    const row = db.prepare("SELECT status, attempts, result_json FROM ans_node_requests WHERE id='lease-1'").get() as {
      status: string;
      attempts: number;
      result_json: string;
    };
    expect(row.status).toBe('error');
    expect(row.attempts).toBe(1);
    expect(JSON.parse(row.result_json).reason).toBe('lease_expired');
  });

  it('心跳续租：活着的 assigned 件不被误收口', async () => {
    insertPending('renew-1', 'text', 0);
    await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    db.prepare("UPDATE ans_node_requests SET lease_expires_at = datetime('now','+1 minute') WHERE id='renew-1'").run();
    await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    const row = db
      .prepare(
        "SELECT status, (julianday(lease_expires_at) - julianday('now')) * 86400 AS sec FROM ans_node_requests WHERE id='renew-1'",
      )
      .get() as { status: string; sec: number };
    expect(row.status).toBe('assigned');
    expect(row.sec).toBeGreaterThan(800);
  });

  it('积压择机：同层同分，积压少的节点胜出', async () => {
    // 让两台机器容量同、都空闲；给 A 制造 1 条未收口积压
    db.prepare(
      `INSERT INTO ans_node_requests (id, category, payload_json, requester_key_prefix, target_node_id, status, claimed_at)
       VALUES ('backlog-a', 'text', '{}', 'req00000', ?, 'assigned', datetime('now'))`,
    ).run(NODE_A);
    const r = await call('POST', '/api/v1/nodes/requests', requester, { category: 'text', payload: { taskId: 't-1' } });
    expect(r.status).toBe(201);
    expect(r.json.data.target_node_id).toBe(NODE_B);
    expect(r.json.data.selection.backlog).toBe(0);
  });

  it('旧客户端兼容：不带 priority 的提交仍落 0 并可认领', async () => {
    const r = await call('POST', '/api/v1/nodes/requests', requester, {
      category: 'text',
      payload: {},
      target_node_id: NODE_A,
    });
    expect(r.status).toBe(201);
    expect(r.json.data.priority).toBe(0);
    const got = await call('GET', `/api/v1/nodes/requests?node_id=${NODE_A}`, workerA);
    expect(got.status).toBe(200);
    expect((got.json.data as Array<{ id: string }>).some((x) => x.id === r.json.data.id)).toBe(true);
  });
});

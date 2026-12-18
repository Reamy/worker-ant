/**
 * zx_20261217_3 B3 回归（M-23）：MCP 服务「禁用 / 启用」语义（软禁用）。
 *
 * 病根：DELETE 仅置 status='disabled' 但桌面列表固定 ?all=1 全量显示且叫「删除」⇒ 用户以为删不掉；
 *   健康检查可把 disabled 复活；禁用后仍可能被当作可用。本测试钉住：
 *   · POST /:id/disable 置 disabled + user_disabled=1；默认列表不含、?all=1 可见；
 *   · POST /:id/enable 恢复 active + user_disabled=0；
 *   · 用户禁用后 PUT 编辑保持禁用、health-check / refresh 拒绝且不复活；
 *   · DELETE 兼容语义=禁用（user_disabled=1）；
 *   · 健康检查调度器源码跳过 user_disabled 行。
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Elysia } from 'elysia';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mcpRoutes } from '../routes/mcp.js';
import { handleRouteError } from '../utils/error-handler.js';

function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE ans_mcp_servers (
      id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, endpoint TEXT NOT NULL,
      transport TEXT DEFAULT 'streamable-http', auth_config TEXT DEFAULT '{"type":"none"}',
      status TEXT DEFAULT 'active', health_check_at TEXT, cached_tools TEXT DEFAULT '[]',
      cached_server_info TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')),
      user_disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE ans_audit_logs (id TEXT PRIMARY KEY, actor TEXT, action TEXT, resource_type TEXT, resource_id TEXT, detail TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')));
  `);
  return db;
}

describe('zx_20261217_3 B3 MCP 禁用/启用语义（软禁用）', () => {
  let db: Database.Database;
  const buildApp = (d: Database.Database) => new Elysia().onError(handleRouteError).use(mcpRoutes(d));
  let app: ReturnType<typeof buildApp>;

  beforeAll(() => {
    db = makeDb();
    app = buildApp(db);
    db.prepare(
      "INSERT INTO ans_mcp_servers (id, name, endpoint, status) VALUES ('sfi-1', 'SFI ERP MCP', 'http://localhost:19979/mcp', 'active')",
    ).run();
  });

  const req = (path: string, method = 'GET', body?: unknown) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    );

  it('disable 后置 disabled + user_disabled=1；默认列表不含，all=1 可见', async () => {
    const r = await req('/api/v1/mcp/sfi-1/disable', 'POST');
    expect(r.status).toBe(200);
    const row = db.prepare("SELECT status, user_disabled FROM ans_mcp_servers WHERE id = 'sfi-1'").get() as {
      status: string;
      user_disabled: number;
    };
    expect(row.status).toBe('disabled');
    expect(Number(row.user_disabled)).toBe(1);
    const active = (await (await req('/api/v1/mcp')).json()) as { data: unknown[] };
    expect(active.data.some((x) => (x as { id: string }).id === 'sfi-1')).toBe(false);
    const all = (await (await req('/api/v1/mcp?all=1')).json()) as { data: Array<{ id: string }> };
    expect(all.data.some((x) => x.id === 'sfi-1')).toBe(true);
  });

  it('用户禁用后：编辑保持禁用、health-check 与 refresh 被拒且不复活', async () => {
    const put = await req('/api/v1/mcp/sfi-1', 'PUT', { name: 'SFI ERP MCP', endpoint: 'http://localhost:19979/mcp' });
    expect(put.status).toBe(200);
    let row = db.prepare("SELECT status, user_disabled FROM ans_mcp_servers WHERE id = 'sfi-1'").get() as {
      status: string;
      user_disabled: number;
    };
    expect(row.status).toBe('disabled');
    const hc = await req('/api/v1/mcp/sfi-1/health-check', 'POST');
    expect(hc.status).toBe(400);
    const rf = await req('/api/v1/mcp/sfi-1/refresh', 'POST');
    expect(rf.status).toBe(400);
    const after = db.prepare("SELECT status FROM ans_mcp_servers WHERE id = 'sfi-1'").get() as { status: string };
    expect(after.status).toBe('disabled');
  });

  it('enable 后恢复 active + user_disabled=0，默认列表重新可见', async () => {
    const r = await req('/api/v1/mcp/sfi-1/enable', 'POST');
    expect(r.status).toBe(200);
    const row = db.prepare("SELECT status, user_disabled FROM ans_mcp_servers WHERE id = 'sfi-1'").get() as {
      status: string;
      user_disabled: number;
    };
    expect(row.status).toBe('active');
    expect(Number(row.user_disabled)).toBe(0);
    const active = (await (await req('/api/v1/mcp')).json()) as { data: Array<{ id: string }> };
    expect(active.data.some((x) => x.id === 'sfi-1')).toBe(true);
  });

  it('DELETE 兼容语义=禁用（user_disabled=1）', async () => {
    const r = await req('/api/v1/mcp/sfi-1', 'DELETE');
    expect(r.status).toBe(200);
    const row = db.prepare("SELECT status, user_disabled FROM ans_mcp_servers WHERE id = 'sfi-1'").get() as {
      status: string;
      user_disabled: number;
    };
    expect(row.status).toBe('disabled');
    expect(Number(row.user_disabled)).toBe(1);
  });

  it('health-check-scheduler 跳过 user_disabled 行（源码接线钉住）', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(here, '../services/health-check-scheduler.ts'), 'utf-8');
    expect(src).toContain('user_disabled');
    expect(src).toMatch(/Number\(server\.user_disabled\) === 1\)\s*continue/);
  });
});

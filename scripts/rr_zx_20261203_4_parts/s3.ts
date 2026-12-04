/**
 * zx_20261203_4 S3「配岗」——长描述岗位建议不再被稀释。
 *
 * 断言口径：
 *   · 长文本（>80 token）按封顶分母算覆盖率：10 命中能过 0.12；
 *   · 短文本（≤80 token）行为逐字不变：2 命中/20 token 仍不过线；
 *   · 长文本但只有 2 个泛词命中仍不误报。
 */
import type Database from 'better-sqlite3';
import type { RrHarness } from '../rr_zx_20261203_4.js';
import { suggestPositionsForTask, POSITION_SUGGEST_MAX_DENOM } from '../../apps/worker-ant-desktop/src/main/core/positions.js';

function mkPos(db: Database.Database, id: string, name: string, rules: string): void {
  db.prepare(
    `INSERT INTO wa_positions (id, name, category, description, skills_json, rules_json, knowledge_json, enabled, builtin, version)
     VALUES (?, ?, 'tech', '长描述岗位建议测试', '[]', ?, '[]', 1, 0, 1)`,
  ).run(id, name, JSON.stringify([rules]));
}
function bind(db: Database.Database, projectId: string, positionId: string): void {
  db.prepare('INSERT INTO wa_project_positions (project_id, position_id, enabled) VALUES (?, ?, 1)').run(projectId, positionId);
}

const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa'];
const fillers = (n: number): string => Array.from({ length: n }, (_, i) => `zz${i}x`).join(' ');

export function runS3(h: RrHarness): void {
  console.log('\n=== S3 配岗：长描述岗位建议 ===');
  const db = h.mkdb();
  mkPos(db, 'pos_s3', 'S3长文本岗', WORDS.join(' '));
  bind(db, 'p', 'pos_s3');

  h.ok(POSITION_SUGGEST_MAX_DENOM > 0 && POSITION_SUGGEST_MAX_DENOM <= 1000, 'S3-a0 分母上限常量为正且有限');

  // 长文本：10 命中 / 210+ token ⇒ 10/80=0.125 过线（旧 10/210 恒空）。
  {
    const text = `${WORDS.join(' ')} ${fillers(200)}`;
    const s = suggestPositionsForTask(db, { projectId: 'p', title: 'S3 长描述', description: text });
    h.ok(s.length > 0, 'S3-a1 长描述 10 命中能产出建议', `${s.length} 个`);
    h.eq(s[0]?.positionId, 'pos_s3', 'S3-a2 命中岗位正确');
    h.ok((s[0]?.score ?? 0) >= 0.12, 'S3-a3 基础分过准入线', String(s[0]?.score));
  }

  // 短文本：2 命中 / 20 token ⇒ 0.10 < 0.12，仍不产出（封顶不得放宽短文本）。
  {
    const text = `${WORDS.slice(0, 2).join(' ')} ${fillers(18)}`;
    const s = suggestPositionsForTask(db, { projectId: 'p', title: '短', description: text });
    h.eq(s.length, 0, 'S3-b1 短文本 2 命中/20 token 仍不过线');
  }

  // 短文本正标本：2 命中 / 3 token ⇒ 过线（短文本原有行为保留）。
  {
    const s = suggestPositionsForTask(db, { projectId: 'p', title: '短', description: WORDS.slice(0, 2).join(' ') });
    h.ok(s.length > 0 && s[0]?.positionId === 'pos_s3', 'S3-b2 短文本高覆盖仍产出建议');
  }

  // 长文本但只有 2 个泛词命中：2/80=0.025，不得误报。
  {
    const text = `${WORDS.slice(0, 2).join(' ')} ${fillers(200)}`;
    const s = suggestPositionsForTask(db, { projectId: 'p', title: '长', description: text });
    h.eq(s.length, 0, 'S3-c1 长文本仅 2 命中不误报');
  }

  // 长文本但只有 1 命中：连最少命中数都不过。
  {
    const text = `${WORDS.slice(0, 1).join(' ')} ${fillers(200)}`;
    const s = suggestPositionsForTask(db, { projectId: 'p', title: '长', description: text });
    h.eq(s.length, 0, 'S3-c2 长文本仅 1 命中不误报');
  }
}

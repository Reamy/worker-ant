/**
 * zx_20261222_4 B2 受控复跑：推广模板 + 内置推广技能（G3 / G5 模板侧）。
 *
 * 分组：
 *   A 模板：promotion_push / promotion_patrol 形状（≥2 子任务 / 中文关键词）与匹配正反标本
 *   B 技能：promotion_ops 在 listSkills executable=true；executeSkill 返回指令含 USP/清单/账本/停手线
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { TASK_TEMPLATES, loadTemplatePool, matchTaskTemplate } from '../apps/worker-ant-desktop/src/main/core/task-templates.js';
import { executeSkill, listSkills } from '../apps/worker-ant-desktop/src/main/core/skill-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual); const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const SELF = path.basename(__filename).replace(/\.ts$/, '');

function seededDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE wa_task_templates (
    id TEXT PRIMARY KEY, name TEXT, category TEXT, description TEXT, subtasks TEXT, keywords TEXT,
    status TEXT, priority INTEGER, source TEXT, match_count INTEGER, created_at TEXT, updated_at TEXT
  )`);
  const ins = db.prepare('INSERT INTO wa_task_templates (id, name, category, description, subtasks, keywords, status, priority, source, match_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const t of Object.values(TASK_TEMPLATES)) {
    ins.run(t.id, t.name, t.category, t.description, JSON.stringify(t.subtasks), JSON.stringify(t.keywords), 'active', t.priority ?? 0, 'system', 0);
  }
  loadTemplatePool(db as never);
  return db;
}

async function main(): Promise<void> {
  console.log('\n【A】推广模板');
  {
    for (const id of ['promotion_push', 'promotion_patrol'] as const) {
      const t = TASK_TEMPLATES[id];
      ok(!!t, `A0 ${id} 在 TASK_TEMPLATES 在册`);
      ok(!!t && Array.isArray(t.subtasks) && t.subtasks.length >= 2, `A1 ${id} 子任务 ≥2`, String(t?.subtasks?.length ?? 0));
      ok(!!t && t.subtasks.every((s) => s.title.trim() && s.description.trim() && s.acceptance_criteria.trim()), `A2 ${id} 每子任务有标题/描述/验收`);
      ok(!!t && t.keywords.some((k) => /[一-龥]/.test(k)), `A3 ${id} 含中文关键词`);
      ok(!!t && t.description.trim().length > 0, `A4 ${id} 描述非空`);
    }
    const pushSrc = JSON.stringify(TASK_TEMPLATES.promotion_push);
    ok(pushSrc.includes('yy_20261222_1') && pushSrc.includes('launch-post.md') && pushSrc.includes('执行在你机器上，任务不睡觉'),
      'A5 promotion_push 子任务指向方案/文案真源与唯一 USP');
    ok(pushSrc.includes('promotion_ledger') && pushSrc.includes('needs_human'), 'A6 promotion_push 含记账与停手要求');
    const patrolSrc = JSON.stringify(TASK_TEMPLATES.promotion_patrol);
    ok(patrolSrc.includes('不重试、不绕过') && patrolSrc.includes('逐次确认') && patrolSrc.includes('冷私信'),
      'A7 promotion_patrol 写清停手、逐次确认与不做冷私信');

    const db = seededDb();
    const hit = matchTaskTemplate(db as never, '推广运营发帖：写公众号与头条号文案', '');
    eq(hit?.template.id, 'promotion_push', 'A8 正标本：推广运营发帖题面命中 promotion_push');
    const hitPatrol = matchTaskTemplate(db as never, '推广巡检：评论巡检与私信巡检', '');
    eq(hitPatrol?.template.id, 'promotion_patrol', 'A9 正标本：推广巡检题面命中 promotion_patrol');
    const neg1 = matchTaskTemplate(db as never, '搭建一个内部管理后台', '');
    ok(neg1?.template.id !== 'promotion_push' && neg1?.template.id !== 'promotion_patrol',
      'A10 反标本：普通建设题面不误命中推广模板', String(neg1?.template.id ?? 'null'));
    const neg2 = matchTaskTemplate(db as never, '启动 TrendRadar MCP Server 并注册', '');
    ok(neg2?.template.id !== 'promotion_push' && neg2?.template.id !== 'promotion_patrol',
      'A11 反标本：部署题面不误命中推广模板', String(neg2?.template.id ?? 'null'));
    db.close();

    const dbSrc = (await import('node:fs')).readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/database.ts'), 'utf-8');
    ok(/for \(const tpl of Object\.values\(TASK_TEMPLATES\)\)/.test(dbSrc), 'A12 种子遍历 Object.values(TASK_TEMPLATES)（老库增量补种同源）');
  }

  console.log('\n【B】内置技能 promotion_ops');
  {
    const list = listSkills();
    const s = list.find((x) => x.name === 'promotion_ops');
    ok(!!s, 'B1 listSkills 含 promotion_ops');
    eq(s?.executable, true, 'B2 promotion_ops 标 executable:true（有 content）');
    const raw = await executeSkill('promotion_ops', '');
    const out = JSON.parse(raw) as { skill?: string; type?: string; description?: string; instructions?: string };
    eq(out.skill, 'promotion_ops', 'B3 executeSkill 返回 skill 名');
    eq(out.type, 'prompt', 'B4 提示词型（未新增代码执行器）');
    const ins = String(out.instructions ?? '');
    for (const needle of ['执行在你机器上，任务不睡觉', '本机私有的 AI 打工队', '发布前 10 项清单', 'promotion_ledger', 'needs_human', '不补 0', '不做冷私信/群发/买号/买量/刷评/自问自答']) {
      ok(ins.includes(needle), `B5 指令含「${needle}」`);
    }
    ok(ins.includes('公众号') && ins.includes('头条号') && ins.includes('百家号'), 'B6 指令含推广平台矩阵');
    ok(ins.includes('publish.browser_publish') && ins.includes('逐次确认'), 'B7 指令含发布闸与逐次确认');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});

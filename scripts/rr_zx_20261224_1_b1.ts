/**
 * zx_20261224_1 B1 受控复跑：推广口径/操作卡同步 + 账号名例外 + 技能截断修复 + 数据巡检模板。
 *
 * 分组：
 *   A promotion_ops 技能：实测状态写实、账号名例外、微头条卡、ledger update、promotion_metrics、未截断
 *   B 模板：promotion_push 去矛盾/补微头条；promotion_metrics 形状与匹配正反标本
 *   C 文档/方案：yy / launch-post / biz 的「工蚁AI」例外；docs 同步
 *   D 截断上限：MAX_PROMPT_SKILL_CHARS > 4000 且两处均用同一常量
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { executeSkill, MAX_PROMPT_SKILL_CHARS } from '../apps/worker-ant-desktop/src/main/core/skill-registry.js';
import { TASK_TEMPLATES, loadTemplatePool, matchTaskTemplate } from '../apps/worker-ant-desktop/src/main/core/task-templates.js';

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
  console.log('\n【A】promotion_ops 技能');
  {
    const sk = JSON.parse(await executeSkill('promotion_ops', '')) as { instructions?: string };
    const ins = String(sk.instructions ?? '');
    for (const [needle, label] of [
      ['工蚁AI', 'A1 账号名例外写入技能'],
      ['实测状态（2026-12-24）：头条号（图文/微头条）、微信公众号（图文）、百家号（图文）的存草稿+正文+多图+封面已实测', 'A2 实测状态写实'],
      ['知乎/掘金/即刻编辑器尚未实测', 'A3 未实测平台如实标注'],
      ['头条微头条', 'A4 含头条微头条操作卡'],
      ['profile_v4/weitoutiao/publish', 'A5 微头条入口写实'],
      ['存草稿后必须到草稿箱', 'A6 草稿箱二次核验要求'],
      ['action=update', 'A7 账本 update 口径'],
      ['promotion_metrics', 'A8 数据巡检模板口径'],
      ['版本号与当前对外版本一致', 'A9 版本号单源口径'],
      ['八、红线：不做冷私信/群发/买号/买量/刷评/自问自答', 'A10 红线未被截断'],
    ] as Array<[string, string]>) ok(ins.includes(needle), label, needle);
    ok(!ins.includes('版本号 v0.14.0'), 'A11 技能不再写死 v0.14.0');
    ok(!ins.includes('除公众号外，头条号/知乎/掘金/即刻/百家号的编辑器尚未实测'), 'A12 旧矛盾句已移除');
    ok(ins.includes('仅存草稿模式：绝不点 发表/群发/发布'), 'A13 仅存草稿旧 needle 保留且限定作用域');
    ok(ins.includes('正式对外发布仅在用户显式要求'), 'A14 正式发布口径保留');
  }

  console.log('\n【B】模板');
  {
    const pushSrc = JSON.stringify(TASK_TEMPLATES.promotion_push);
    ok(pushSrc.includes('已实测平台：头条号（图文/微头条）、微信公众号（图文）、百家号（图文）'), 'B1 promotion_push 实测状态写实');
    ok(pushSrc.includes('知乎/掘金/即刻编辑器尚未实测'), 'B2 promotion_push 未实测平台如实标注');
    ok(pushSrc.includes('profile_v4/weitoutiao/publish'), 'B3 promotion_push 含微头条入口');
    ok(pushSrc.includes('action=update'), 'B4 promotion_push 含指标回写口径');
    ok(pushSrc.includes('默认只存草稿'), 'B5 promotion_push 默认只存草稿口径');
    ok(!pushSrc.includes('除公众号外各平台编辑器尚未实测'), 'B6 旧矛盾句已移除');
    ok(pushSrc.includes('不要写死 iframe') && pushSrc.includes('不要改写 selector') && pushSrc.includes('browser_act upload'), 'B7 旧 needle 保留');

    const m = TASK_TEMPLATES.promotion_metrics;
    ok(!!m, 'B8 promotion_metrics 在 TASK_TEMPLATES 在册');
    ok(Array.isArray(m?.subtasks) && m.subtasks.length >= 2, 'B9 promotion_metrics 子任务 ≥2');
    ok(m?.subtasks.every((s) => s.title.trim() && s.description.trim() && s.acceptance_criteria.trim()), 'B10 子任务字段齐全');
    const mSrc = JSON.stringify(m);
    ok(mSrc.includes('promotion_ledger') && mSrc.includes('update') && mSrc.includes('不要重复 append') && mSrc.includes('不补 0'), 'B11 模板含 update/不重复 append/不补 0');
    ok(mSrc.includes('needs_human') && mSrc.includes('不重试'), 'B12 模板含停手线');
    ok(m?.keywords.some((k) => /[一-龥]/.test(k)), 'B13 含中文关键词');

    const db = seededDb();
    try {
      const hit = matchTaskTemplate(db as never, '推广数据巡检与账本更新：读取头条号数据后台并回写指标', '');
      eq(hit?.template.id, 'promotion_metrics', 'B14 正标本命中 promotion_metrics');
      const neg = matchTaskTemplate(db as never, '搭建一个内部管理后台', '');
      ok(neg?.template.id !== 'promotion_metrics', 'B15 反标本不误命中 promotion_metrics', String(neg?.template.id ?? 'null'));
      const hitPush = matchTaskTemplate(db as never, '推广运营发帖：写公众号与头条号文案', '');
      eq(hitPush?.template.id, 'promotion_push', 'B16 旧正标本仍命中 promotion_push');
    } finally { db.close(); }
  }

  console.log('\n【C】文档 / 方案口径');
  {
    const yy = fs.readFileSync(path.join(root, 'business-plan/tg/yy_20261222_1.md'), 'utf-8');
    ok(yy.includes('保留现有账号名「**工蚁AI**」'), 'C1 yy §3.2 记录账号名例外');
    ok(yy.includes('| 微信公众号（订阅号） | **工蚁AI**'), 'C2 yy §4.2 表格写实');
    const launch = fs.readFileSync(path.join(root, 'business-plan/materials/launch-post.md'), 'utf-8');
    ok(launch.includes('工蚁AI'), 'C3 launch-post 记录账号名例外');
    const biz = fs.readFileSync(path.join(root, 'business-plan/plans/biz_20261022.md'), 'utf-8');
    ok(biz.includes('工蚁AI'), 'C4 biz 记录账号名例外');
    const doc1 = fs.readFileSync(path.join(root, 'docs/browser-publishing.md'), 'utf-8');
    ok(doc1.includes('已实测（2026-12-23）') && doc1.includes('知乎/掘金/即刻编辑器尚未实测') && doc1.includes('action=update'), 'C5 browser-publishing 文档同步');
    const doc2 = fs.readFileSync(path.join(root, 'docs/USER_GUIDE.md'), 'utf-8');
    ok(doc2.includes('promotion_metrics') && doc2.includes('`update`') && doc2.includes('工蚁AI'), 'C6 USER_GUIDE 同步');
  }

  console.log('\n【D】技能截断上限');
  {
    ok(MAX_PROMPT_SKILL_CHARS >= 12000, 'D1 MAX_PROMPT_SKILL_CHARS ≥ 12000', String(MAX_PROMPT_SKILL_CHARS));
    const src = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/skill-registry.ts'), 'utf-8');
    ok(!/\.slice\(0,\s*4000\)/.test(src), 'D2 不再有 slice(0, 4000) 截断');
    const uses = (src.match(/MAX_PROMPT_SKILL_CHARS/g) ?? []).length;
    ok(uses >= 3, 'D3 常量定义 + 两处调用同源', String(uses));
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});

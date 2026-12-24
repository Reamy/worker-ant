/**
 * zx_20261222_8 受控复跑：R7-D 内置模板随源码同步
 *   A 纯函数：指纹稳定/敏感 + legacy 指纹
 *   B 真 initDatabase（临时库）：旧版 promotion_push 自动升级 / 用户编辑保护 / disabled 不复活 / 幂等 / settings 指纹落库
 *   C 源码形状：保留 INSERT OR IGNORE 增量补种与既有循环（旧断言 M15/A12）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  TASK_TEMPLATES,
  TEMPLATE_SEED_HASH_SETTING,
  LEGACY_TEMPLATE_SEED_HASHES,
  templateSeedHash,
} from '../apps/worker-ant-desktop/src/main/core/task-templates.js';

process.env.WA_DB_DRIVER = 'node-sqlite';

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

// r4 fcf0368a 时的旧版 promotion_push（live 库实存旧行；仅测试夹具）
const LEGACY_PUSH = {
  name: '推广运营发帖',
  category: 'document',
  description: '按推广方案定题 → 生成多平台变体稿 → 过检查清单 → 受控发布并记账',
  subtasks: [
    {
      title: '定题与发布前检查',
      description: '读取 business-plan/tg/yy_20261222_1.md 与 business-plan/materials/launch-post.md（若当前项目不是工蚁仓，则用 promotion_ops 技能内置口径）。确认当日主题、唯一 USP「执行在你机器上，任务不睡觉。」与唯一 CTA，列出目标平台（头条号/公众号/知乎/掘金/即刻/百家号）并逐条核对发布前 10 项清单（含禁词、隐私口径、版本号、脱敏）。不得编造数据或案例。',
      acceptance_criteria: '主题/唯一 USP/唯一 CTA/目标平台/清单核对结果齐全，禁词命中为 0',
    },
    {
      title: '生成多平台变体稿',
      description: '一稿多形：由同一母本改写为头条微头条与图文、微信公众号长文、知乎回答或专栏、掘金长文/评论更新、即刻短帖等；各平台开头/标题/CTA 至少改一处，不原样复制三段以上。稿件写入当前项目工作目录 promotion/outbox/<日期>/ 并逐篇标注来源与边界。',
      acceptance_criteria: '每个目标平台有对应稿件文件，标题/CTA/边界段齐全，文件落盘且非空',
    },
    {
      title: '受控发布并记账',
      description: '用浏览器代发工具（browser_status/launch/open/read/act）在已登录会话里操作白名单平台；发布前需用户打开 publish.browser_publish 并对每次发布逐次确认；遇到验证码/滑块/实名/登录墙立即停手交回用户（needs_human），不重试不绕过。发布后用 promotion_ledger（action=append）记录 platform/title/url/published_at(UTC)/screenshot_path；未采集的指标留空，不补 0。',
      acceptance_criteria: '已发布内容有链接与 UTC 时刻；promotion_ledger 落行 0→1；遇人工闸如实记录停手原因',
    },
  ],
  keywords: ['推广运营', '推广发帖', '发推文', '公众号', '头条号', '百家号', '文案', 'promotion_push'],
};

async function main(): Promise<void> {
  console.log('\n【A】指纹纯函数');
  {
    const h1 = templateSeedHash(TASK_TEMPLATES.promotion_push);
    const h2 = templateSeedHash(TASK_TEMPLATES.promotion_push);
    eq(h1, h2, 'A1 指纹稳定（同内容同 hash）');
    eq(h1.length, 16, 'A2 指纹长度 16');
    const changed = { ...TASK_TEMPLATES.promotion_push, description: TASK_TEMPLATES.promotion_push.description + 'x' };
    ok(templateSeedHash(changed) !== h1, 'A3 内容变更 ⇒ 指纹变更');
    eq(templateSeedHash(LEGACY_PUSH), LEGACY_TEMPLATE_SEED_HASHES.promotion_push, 'A4 legacy 夹具指纹 == 内置 legacy 常量');
    eq(LEGACY_TEMPLATE_SEED_HASHES.promotion_push, '20f263584401f281', 'A5 live 旧行指纹常量在册');
  }

  console.log('\n【B】真 initDatabase（临时库）');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${SELF}-`));
  const { initDatabase } = await import('../apps/worker-ant-desktop/src/main/database.js');
  try {
    // B1 首种：新库直接得到新版内容 + settings 指纹
    {
      const db = initDatabase(tmp);
      const row = db.prepare("SELECT description, subtasks, source, status FROM wa_task_templates WHERE id = 'promotion_push'").get() as { description: string; subtasks: string; source: string; status: string };
      ok(row.subtasks.includes('不要写死 iframe') && row.subtasks.includes('不要改写 selector') && row.subtasks.includes('browser_act upload'), 'B1 新库首种即新版 promotion_push');
      eq([row.source, row.status], ['system', 'active'], 'B2 首种 source/status 正确');
      const h = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(TEMPLATE_SEED_HASH_SETTING) as { value?: string } | undefined;
      const map = JSON.parse(String(h?.value ?? '{}')) as Record<string, string>;
      eq(map.promotion_push, templateSeedHash(TASK_TEMPLATES.promotion_push), 'B3 seed hash map 落库');
      db.close();
    }

    // 模拟老库：把 promotion_push 写回 r4 旧内容并清掉 seed hash map
    {
      const d = new DatabaseSync(path.join(tmp, 'worker-ant-server.db'));
      d.prepare("UPDATE wa_task_templates SET name = ?, category = ?, description = ?, subtasks = ?, keywords = ?, updated_at = '2026-12-22 08:15:04' WHERE id = 'promotion_push'")
        .run(LEGACY_PUSH.name, LEGACY_PUSH.category, LEGACY_PUSH.description, JSON.stringify(LEGACY_PUSH.subtasks), JSON.stringify(LEGACY_PUSH.keywords));
      d.prepare('DELETE FROM wa_settings WHERE key = ?').run(TEMPLATE_SEED_HASH_SETTING);
      d.close();
    }

    // B4 老库升级：legacy 指纹命中 ⇒ 更新为源码新版，且不改 source/status/match_count
    {
      const db = initDatabase(tmp);
      const row = db.prepare("SELECT name, description, subtasks, keywords, source, status, match_count, priority FROM wa_task_templates WHERE id = 'promotion_push'").get() as { name: string; description: string; subtasks: string; keywords: string; source: string; status: string; match_count: number; priority: number };
      ok(row.subtasks.includes('不要写死 iframe') && row.subtasks.includes('不要改写 selector') && row.subtasks.includes('browser_act upload'), 'B4 老库旧版 promotion_push 重启自动升级为新版');
      eq(row.description, TASK_TEMPLATES.promotion_push.description, 'B5 description 同步为源码');
      eq([row.source, row.status], ['system', 'active'], 'B6 升级不改 source/status');
      eq([row.match_count, row.priority], [0, 0], 'B7 升级不改 match_count/priority');
      const h = db.prepare('SELECT value FROM wa_settings WHERE key = ?').get(TEMPLATE_SEED_HASH_SETTING) as { value?: string } | undefined;
      const map = JSON.parse(String(h?.value ?? '{}')) as Record<string, string>;
      eq(map.promotion_push, templateSeedHash(TASK_TEMPLATES.promotion_push), 'B8 升级后 seed hash 刷新');
      // 模拟用户编辑 promotion_patrol；同时禁用 weekly_report
      db.prepare("UPDATE wa_task_templates SET description = '用户自定义巡检模板' WHERE id = 'promotion_patrol'").run();
      db.prepare("UPDATE wa_task_templates SET status = 'disabled', description = '用户禁用且改过' WHERE id = 'weekly_report'").run();
      db.close();
    }

    // B9 用户编辑/disabled 保护：重启不得覆盖/复活
    {
      const db = initDatabase(tmp);
      const patrol = db.prepare("SELECT description, source, status FROM wa_task_templates WHERE id = 'promotion_patrol'").get() as { description: string; source: string; status: string };
      eq(patrol.description, '用户自定义巡检模板', 'B9 用户编辑过的 system 模板不被覆盖');
      const wr = db.prepare("SELECT description, status FROM wa_task_templates WHERE id = 'weekly_report'").get() as { description: string; status: string };
      eq([wr.description, wr.status], ['用户禁用且改过', 'disabled'], 'B10 disabled 行不复活不改写');
      const push = db.prepare("SELECT subtasks FROM wa_task_templates WHERE id = 'promotion_push'").get() as { subtasks: string };
      ok(push.subtasks.includes('不要写死 iframe'), 'B11 已升级行再次重启仍为新版（幂等）');
      db.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\n【C】源码形状 / 旧断言兼容');
  {
    const dbSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/database.ts'), 'utf-8');
    ok(dbSrc.includes('INSERT OR IGNORE INTO wa_task_templates'), 'C1 保留 INSERT OR IGNORE 增量补种（M15-4）');
    ok(/for \(const tpl of Object\.values\(TASK_TEMPLATES\)\)/.test(dbSrc), 'C2 保留既有循环形状（M15-5/A12）');
    ok(dbSrc.includes("source !== 'system' || existing.status !== 'active'") && dbSrc.includes('LEGACY_TEMPLATE_SEED_HASHES'), 'C3 仅 active system + 指纹匹配才同步，条件在册');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});

/**
 * zx_20261222_5 B2 受控复跑：推广任务形态规则 + 禁词/边界预检工具 promotion_check。
 *
 * 分组：
 *   A 形态：短推广题面 ⇒ document 且工具面含 write/promotion_ledger/promotion_check/browser_act；既有题面不误伤
 *   B 纯函数 guard：越界 errors / 否定语境豁免 / 边界 warnings / 合法文案零 error
 *   C 工具与注册：promotion_check 真跑、TOOL_METAS 对账、promotion_ops 技能提示
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ARCHETYPE_TOOL_CATEGORIES,
  availableToolNames,
  classifyArchetypeDetailed,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import { PROMOTION_FORBIDDEN_RULES, scanPromotionCopy } from '../apps/worker-ant-desktop/src/main/core/promotion-guard.js';
import { promotionTools, PROMOTION_CHECK_TOOL_NAME } from '../apps/worker-ant-desktop/src/main/core/tools/promotion.js';
import { TOOL_METAS } from '../apps/worker-ant-desktop/src/main/core/tool-registry.js';
import { WORLD_MUTATING_TOOLS } from '../apps/worker-ant-desktop/src/main/core/tools/mutation-gate.js';
import { executeSkill } from '../apps/worker-ant-desktop/src/main/core/skill-registry.js';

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

async function main(): Promise<void> {
  console.log('\n【A】推广任务形态规则');
  {
    for (const title of ['推广运营发帖', '整理今日推广周账', '帮我回复公众号评论', '推广评论/私信巡检', '头条号图文发布']) {
      const d = classifyArchetypeDetailed(title);
      const tools = availableToolNames(d.archetype);
      ok(d.archetype === 'document', `A1 「${title}」判 document`, `${d.archetype}/${d.reason}`);
      ok(tools.includes('write_file') && tools.includes('promotion_ledger') && tools.includes('promotion_check') && tools.includes('browser_act'),
        `A2 「${title}」工具面含 write_file/promotion_ledger/promotion_check/browser_act`);
    }
    ok(ARCHETYPE_TOOL_CATEGORIES.document.includes('write'), 'A3 document 档含 write 类');
    const old1 = classifyArchetypeDetailed('搭建一个内部管理后台');
    ok(!String(old1.reason).includes('推广'), 'A4 反标本：普通建设题面不命中推广规则', `${old1.archetype}/${old1.reason}`);
    const old2 = classifyArchetypeDetailed('启动 TrendRadar MCP Server 并注册');
    ok(old2.archetype === 'configuration' && !String(old2.reason).includes('推广'), 'A5 反标本：部署题面仍 configuration');
    const old3 = classifyArchetypeDetailed('产品推广营运规划方案编写');
    ok(old3.archetype === 'document', 'A6 既有真标本仍 document', `${old3.archetype}/${old3.reason}`);
  }

  console.log('\n【B】禁词 / 边界预检纯函数');
  {
    const bad: Array<[string, string]> = [
      ['我们支持自动发货，付款即用。', 'auto_delivery'],
      ['工蚁已上架 App Store，欢迎下载。', 'app_store_listed'],
      ['它能自动学会一切，越用越聪明。', 'auto_learn'],
      ['零配置接入所有品牌，自动接管全屋。', 'zero_config_all'],
      ['模型推荐保证最优。', 'guaranteed_best'],
      ['缓存通用省 30%，省一半。', 'savings_promise'],
      ['Windows 版已签名，可无警告安装。', 'win_linux_signed'],
      ['Intel Mac 版可用。', 'intel_mac_available'],
      ['支持云端远程吊销许可。', 'remote_revoke'],
      ['支持无人值守全自动发帖与一键铺发。', 'unattended_posting'],
      ['支持跨机实时同步与云同步。', 'unimplemented_claims'],
      ['72 个工具的元数据表。', 'outdated_tool_count'],
    ];
    for (const [text, code] of bad) {
      const r = scanPromotionCopy(text);
      ok(!r.ok && r.errors.some((e) => e.code === code), `B1 越界文案报 ${code}`, r.errors.map((e) => e.code).join(','));
    }
    ok(PROMOTION_FORBIDDEN_RULES.length >= 10 && PROMOTION_FORBIDDEN_RULES.every((r) => r.code && r.pattern && r.hint), 'B2 词表每项带 code/pattern/hint');

    const good = '执行在你机器上，任务不睡觉。本机私有的 AI 打工队。代码不经过我们的服务器；执行在你机器上；模型端点由你选。Windows/Linux 未签名；Intel Mac 暂未提供，只能从源码跑。打包版匿名使用统计只报 5 个字段，设置可关，实例数不是下载数。许可签发仍由人工完成，不是自动发货。不承诺通用省 X%。';
    const rg = scanPromotionCopy(good);
    eq(rg.ok, true, 'B3 合法边界文案零 error');
    eq(rg.errors, [], 'B4 合法边界文案 errors 为空');
    eq(rg.warnings, [], 'B5 合法边界文案 warnings 为空');

    const neg = scanPromotionCopy('不是自动发货，也不写「付款即用」；不承诺通用省 50%；禁止保证最优。');
    eq(neg.ok, true, 'B6 否定语境豁免（不是自动发货/不写付款即用/不承诺省 50%/禁止保证最优）');

    const w1 = scanPromotionCopy('Windows 和 Linux 都有安装包。');
    ok(w1.ok && w1.warnings.some((w) => w.code === 'win_linux_unsigned_boundary'), 'B7 缺 Windows/Linux 未签名边界 ⇒ warning');
    const w2 = scanPromotionCopy('匿名使用统计只报 5 个字段。');
    ok(w2.ok && w2.warnings.some((w) => w.code === 'anonymous_usage_boundary'), 'B8 匿名统计缺可关/实例数边界 ⇒ warning');
    const w3 = scanPromotionCopy('本机私有，代码不出门。');
    ok(w3.ok && w3.warnings.some((w) => w.code === 'privacy_definition_boundary'), 'B9 缺隐私定义 ⇒ warning');
    const w4 = scanPromotionCopy('Intel Mac 也很好。');
    ok(w4.ok && w4.warnings.some((w) => w.code === 'intel_mac_boundary'), 'B10 提 Intel Mac 未写暂未 ⇒ warning');
    const w5 = scanPromotionCopy('购买后取件激活。');
    ok(w5.ok && w5.warnings.some((w) => w.code === 'license_manual_boundary'), 'B11 提许可/激活未写人工 ⇒ warning');
    const empty = scanPromotionCopy('');
    eq([empty.ok, empty.chars, empty.errors, empty.warnings], [true, 0, [], []], 'B12 空串返回 ok true / 0 字（工具层另行拒空）');
  }

  console.log('\n【C】工具 promotion_check 与注册');
  {
    const db = new DatabaseSync(':memory:');
    const deps = { db, ctx: { dataDir: '' }, taskId: 'task-b2', projectId: 'p1', workingDir: tmpCwd(), logger: { info: () => {}, warn: () => {}, error: () => {} } } as never as Parameters<typeof promotionTools>[0];
    const tools = promotionTools(deps);
    ok(!!tools.promotion_check, 'C1 promotionTools 含 promotion_check');
    const run = async (args: Record<string, unknown>) => JSON.parse(await (tools.promotion_check.execute as (a: unknown) => Promise<string>)(args)) as Record<string, unknown>;
    const bad = await run({ text: '支持自动发货' });
    eq(bad.ok, false, 'C2 越界文案 ⇒ ok:false');
    const good = await run({ text: '签发仍由人工，不是自动发货。' });
    eq(good.ok, true, 'C3 合法文案 ⇒ ok:true');
    const empty = await run({ text: '   ' });
    eq(empty.ok, false, 'C4 空文案 ⇒ 工具拒绝');
    db.close();

    const meta = TOOL_METAS.find((m) => m.name === PROMOTION_CHECK_TOOL_NAME);
    ok(!!meta, 'C5 TOOL_METAS 含 promotion_check');
    eq([meta?.category, meta?.isReadOnly], ['readonly', true], 'C6 promotion_check 归 readonly 类（六档底线；不进变更闸）');
    ok(!(WORLD_MUTATING_TOOLS as readonly string[]).includes('promotion_check'), 'C7 只读预检不在 WORLD_MUTATING_TOOLS');
    const regSrc = fs.readFileSync(path.join(root, 'apps/worker-ant-desktop/src/main/core/tool-registry.ts'), 'utf-8');
    const m = regSrc.match(/(\d+)\s*个工具的元数据表/);
    eq(Number(m?.[1]), TOOL_METAS.length, 'C8 注释声明数 === TOOL_METAS.length');

    const sk = JSON.parse(await executeSkill('promotion_ops', '')) as { instructions?: string };
    ok(String(sk.instructions ?? '').includes('promotion_check'), 'C9 promotion_ops 技能提示发布前调 promotion_check');
  }

  console.log(`\n[${SELF}] ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

function tmpCwd(): string {
  const os = { tmpdir: (): string => '/tmp' };
  return os.tmpdir();
}

void main().catch((e) => {
  console.error(`\n[${SELF}] 运行失败：${(e as Error).stack ?? (e as Error).message}`);
  process.exit(1);
});

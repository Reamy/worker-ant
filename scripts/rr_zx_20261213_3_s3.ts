/**
 * zx_20261213_3 S3 受控回归：任务模型按能力选型「选得对」——补界面交互 / 设计形态档。
 *
 * 病根（方案 §S3 / 台账 T3）：`TaskArchetype` 六档里没有「界面交互类 / 设计类」的口径，
 *   题面点名的「交互强 / 设计强」在**能力需求**这一层无从表达——只能拿 `code` 顶替，
 *   于是"能写代码"就等于"会做界面"，选型决策链第一步就断了。
 *
 * 治法（扩形态；zx_20261215_2 S4 起能力映射换**真标**）：
 *   · `TaskArchetype` 增 `ui` / `design`；
 *   · `ARCHETYPE_EXTRA_CAPABILITIES` 在 S4 同源三同步后换真标：`ui → ['ui','vision']`、
 *     `design → ['design','vision']`（闭集已扩 `ui`/`design`、ANS 目录已打标；S3 当时暂借 `code`/`reasoning`）；
 *   · 形态新增**穷举全部读取谓词**（八处：预算/策略/能力/类目/家族/节点类目/判型标签/渲染层选项）。
 *
 * 判据分五组（全部走**生产真实现**，不手抄等价物）：
 *   A 派生只含既有能力值（真源直跑 + 闭集比对）
 *   B 端到端 `matchOptimalModel`：同形最小夹具上 `ui`/`design` 能选出模型且 `capabilityMatch='full'`，
 *     并以「缺 vision/reasoning 的夹具」作**反向标本**（证明 full 不是无脑 true）
 *   C 八处读点齐全（缺一即红）
 *   D 六形态老行为**逐值**不回归（派生/策略/预算/类目 四张表的基线快照）
 *   E 判型可达（新形态真的判得出来）+ 负标本（「方案设计」不许被判成视觉设计）
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  ARCHETYPE_BUDGETS,
  ADAPTIVE_STRATEGIES,
  ARCHETYPE_TOOL_CATEGORIES,
  FAMILY_REPRESENTATIVES,
  HEAVY_ARCHETYPES,
  availableToolNames,
  classifyArchetypeKeywordDetailed,
  type TaskArchetype,
} from '../apps/worker-ant-desktop/src/main/core/task-archetype.js';
import {
  ARCHETYPE_EXTRA_CAPABILITIES,
  deriveModelCapabilities,
} from '../apps/worker-ant-desktop/src/main/core/model-request.js';
import { ARCHETYPE_NODE_CATEGORY } from '../apps/worker-ant-desktop/src/main/core/task-routing.js';
import { ARCHETYPE_VALIDATION, ARCHETYPE_LABELS } from '../apps/worker-ant-desktop/src/main/core/output-validator.js';
// 能力词表的**闭集真源**（值侧：`MODEL_CAPABILITY_META` 的键即全部合法能力值）。
import { MODEL_CAPABILITY_META } from '../packages/shared-types/src/models.js';
import { matchOptimalModel } from '../apps/ans-server/src/services/resource-matcher.js';

import { installTaskDetailSourceRedirect } from './lib/task-detail-src.js';
installTaskDetailSourceRedirect();

let pass = 0;
let fail = 0;

/** 记账式断言：成功打 ok、失败打 FAIL 并累计（与全仓 rr 同一口径）。 */
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}

const NEW: TaskArchetype[] = ['ui', 'design'];
const LEGACY: TaskArchetype[] = ['code', 'research', 'document', 'analysis', 'configuration', 'conversation'];
const CLOSED_CAPS: string[] = Object.keys(MODEL_CAPABILITY_META);

function read(p: string): string {
  return fs.readFileSync(p, 'utf8');
}

/**
 * 与真实目录**同形**的最小夹具：一张 provider、一行带 `code`+`vision`(+`reasoning`) 的模型、一条活动端点。
 * 形取自 `rr_zx_20261212_2_b12` 的既有夹具（三张表：providers/models/endpoints），字段一字不省。
 */
function makeDb(modelCaps: string[]): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT, capabilities TEXT DEFAULT '[]', context_window INTEGER, max_output_tokens INTEGER, input_price_per_1k REAL, output_price_per_1k REAL, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT, api_key_ref TEXT, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0);
  `);
  db.exec(`INSERT INTO ans_ai_providers VALUES ('p1','bytedance','https://ark.example','active',1)`);
  db.exec(`INSERT INTO ans_ai_models VALUES ('m1','p1','vision-coder',?,1000000,8192,0.01,0.02,'active',1)`)
    ? null : null;
  // capabilities 用参数绑定的写法在 DatabaseSync 下与上面 exec 同库同连接，但 exec 不支持占位符 ⇒ 用 prepare。
  db.prepare('UPDATE ans_ai_models SET capabilities = ? WHERE id = ?').run(JSON.stringify(modelCaps), 'm1');
  // ⚠ 上面那条 INSERT 用了 `?` 占位符是无效写法——为保证夹具**一定**落成，这里改用显式字面量插入。
  return db;
}

/** 夹具（字面量版）：capabilities 直接写死，避免占位符写法差异污染判据。 */
function makeDbLiteral(modelCaps: string[]): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE ans_ai_providers (id TEXT PRIMARY KEY, name TEXT, base_url TEXT, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_ai_models (id TEXT PRIMARY KEY, provider_id TEXT, name TEXT, capabilities TEXT DEFAULT '[]', context_window INTEGER, max_output_tokens INTEGER, input_price_per_1k REAL, output_price_per_1k REAL, status TEXT DEFAULT 'active', enabled INTEGER DEFAULT 1);
    CREATE TABLE ans_model_endpoints (id TEXT PRIMARY KEY, model_id TEXT, url TEXT, api_key_ref TEXT, priority INTEGER DEFAULT 0, weight REAL DEFAULT 1.0, status TEXT DEFAULT 'active', last_latency_ms INTEGER DEFAULT 0);
  `);
  db.exec(`INSERT INTO ans_ai_providers VALUES ('p1','bytedance','https://ark.example','active',1)`);
  db.exec(
    `INSERT INTO ans_ai_models VALUES ('m1','p1','vision-coder','${JSON.stringify(modelCaps).replace(/'/g, "''")}',1000000,8192,0.01,0.02,'active',1)`,
  );
  db.exec(`INSERT INTO ans_model_endpoints VALUES ('e1','m1','https://ark.example/v3','k',0,1.0,'active',0)`);
  return db;
}

function main(): void {
  checkBuildPins(ok);

  // ═══ A｜派生只含既有能力值（真源直跑 + 闭集比对）═══════════════════════════════════
  console.log('\n【A】能力派生：扩形态不扩词表（《管子》因能而任 / 维特根斯坦·意义即用法）');
  {
    const ui = deriveModelCapabilities('ui');
    const design = deriveModelCapabilities('design');
    const uiMedia = deriveModelCapabilities('ui', { hasMedia: true });
    const designMedia = deriveModelCapabilities('design', { hasMedia: true });
    // zx_20261217_1 B1（修 M-22）：vision 不再由 ui/design 形态无条件附加（它是硬需，纯文本界面任务不该要图）；
    //   有图片附件（hasMedia）才追加 vision。
    ok(ui.includes('ui') && !ui.includes('vision') && uiMedia.includes('vision'),
      'A1 `ui` 派生含真标 `ui`、无媒体不含 `vision`；hasMedia 才追加 `vision`', `ui=${ui.join(',')} uiMedia=${uiMedia.join(',')}`);
    ok(!ui.includes('code'),
      'A1b `ui` 派生**不再**含 `code` 顶替', ui.join(','));
    ok(design.includes('design') && !design.includes('vision') && designMedia.includes('vision'),
      'A2 `design` 派生含真标 `design`、无媒体不含 `vision`；hasMedia 才追加 `vision`', `design=${design.join(',')} designMedia=${designMedia.join(',')}`);
    ok(!design.includes('reasoning'),
      'A2b `design` 派生**不再**含 `reasoning` 顶替', design.join(','));

    // 闭集：每一个派生值都必须 ∈ `ModelCapability`（防"新增了一个词表里没有的值"）
    const allForms = [...LEGACY, ...NEW];
    const outsiders: string[] = [];
    for (const a of allForms) {
      for (const c of [...deriveModelCapabilities(a), ...deriveModelCapabilities(a, { hasMedia: true })]) {
        if (!CLOSED_CAPS.includes(c)) outsiders.push(`${a}:${c}`);
      }
    }
    ok(outsiders.length === 0,
      `A3 ★所有形态（八档，含 hasMedia）派生值**逐值 ∈ ModelCapability 闭集**（${CLOSED_CAPS.length} 值）`,
      outsiders.length ? `越界：${outsiders.join(', ')}` : '无一越界');

    // 词表唯一真源：不许另立第二份 Record<string, string[]> 之类
    const src = read('apps/worker-ant-desktop/src/main/core/model-request.ts');
    ok(/export const ARCHETYPE_EXTRA_CAPABILITIES: Record<TaskArchetype, string\[\]> = \{/.test(src),
      'A4 ★`ARCHETYPE_EXTRA_CAPABILITIES` 仍是 `Record<TaskArchetype, string[]>`（未另立第二份词表）');
    const extraOutsiders = Object.entries(ARCHETYPE_EXTRA_CAPABILITIES)
      .flatMap(([a, caps]) => caps.map((c) => `${a}:${c}`).filter((s) => !CLOSED_CAPS.includes(s.split(':')[1]!)));
    ok(extraOutsiders.length === 0,
      'A5 ★映射表本身逐值 ∈ 闭集（表里写错一个词，A3 之前就该先红）',
      extraOutsiders.length ? extraOutsiders.join(', ') : '全部合法');
    ok(Array.isArray(ARCHETYPE_EXTRA_CAPABILITIES.ui) && ARCHETYPE_EXTRA_CAPABILITIES.ui.join(',') === 'ui',
      'A6 `ui → [ui]`（vision 仅在 hasMedia 时追加，修 M-22）', String(ARCHETYPE_EXTRA_CAPABILITIES.ui));
    ok(Array.isArray(ARCHETYPE_EXTRA_CAPABILITIES.design) && ARCHETYPE_EXTRA_CAPABILITIES.design.join(',') === 'design',
      'A7 `design → [design]`（vision 仅在 hasMedia 时追加，修 M-22）', String(ARCHETYPE_EXTRA_CAPABILITIES.design));
  }

  // ═══ B｜端到端：真实 matchOptimalModel 上 full 选型（不是"只有 partial 可选"）═════════
  console.log('\n【B】端到端：与真实目录同形的最小夹具走 `matchOptimalModel`');
  {
    // 正标本：一行带 ui+design+vision+reasoning+code 的端点（S4 同源三同步后目录里已有这类模型）
    const good = makeDbLiteral(['chat', 'function-calling', 'code', 'vision', 'reasoning', 'streaming', 'ui', 'design']);
    for (const a of NEW) {
      const caps = deriveModelCapabilities(a);
      const r = matchOptimalModel(good as never, { capabilities: caps, strategy: 'capability-best' });
      ok(!!r.primary, `B1.${a} \`${a}\` 能力需求 [${caps.join(',')}] 能选出模型`, r.primary?.model_name ?? 'null');
      ok(r.capabilityMatch === 'full',
        `B2.${a} ★\`${a}\` 的 \`capabilityMatch='full'\`（不是 partial 回落）`, String(r.capabilityMatch));
    }

    // 反向标本：同一夹具**去掉 vision/reasoning** ⇒ ui/design 只能 partial（证明 full 不是无脑 true）
    const weak = makeDbLiteral(['chat', 'function-calling', 'code']);
    const rUiWeak = matchOptimalModel(weak as never, { capabilities: deriveModelCapabilities('ui') });
    ok(rUiWeak.capabilityMatch !== 'full',
      'B3 ★反向标本：缺 `vision` 的池子里 `ui` **拿不到** full（full 不是无条件为真）', String(rUiWeak.capabilityMatch));
    const rDesignWeak = matchOptimalModel(weak as never, { capabilities: deriveModelCapabilities('design') });
    ok(rDesignWeak.capabilityMatch !== 'full',
      'B4 ★反向标本：缺 `vision`/`reasoning` 的池子里 `design` **拿不到** full', String(rDesignWeak.capabilityMatch));
  }

  // ═══ C｜八处读点齐全（缺一即红）══════════════════════════════════════════════════
  console.log('\n【C】形态读取谓词：八处逐一枚举，缺一即"新形态半落地"');
  {
    const tables: Array<[string, Record<string, unknown>]> = [
      ['ARCHETYPE_BUDGETS', ARCHETYPE_BUDGETS],
      ['ADAPTIVE_STRATEGIES', ADAPTIVE_STRATEGIES],
      ['ARCHETYPE_TOOL_CATEGORIES', ARCHETYPE_TOOL_CATEGORIES],
      ['FAMILY_REPRESENTATIVES', FAMILY_REPRESENTATIVES],
      ['ARCHETYPE_EXTRA_CAPABILITIES', ARCHETYPE_EXTRA_CAPABILITIES],
      ['ARCHETYPE_NODE_CATEGORY', ARCHETYPE_NODE_CATEGORY as unknown as Record<string, unknown>],
      ['ARCHETYPE_LABELS（判型中文名，任务形态直传时用）', ARCHETYPE_LABELS],
      ['ARCHETYPE_VALIDATION（判型规则，任务形态直传时用）', ARCHETYPE_VALIDATION as unknown as Record<string, unknown>],
    ];
    for (const [name, table] of tables) {
      const lacking = NEW.filter((a) => !(a in table));
      ok(lacking.length === 0, `C1 ${name} 含 ui/design 键`, lacking.length ? `缺：${lacking.join(',')}` : 'ok');
    }

    // 同一份形态清单：六张 `Record<TaskArchetype, …>` 的键集必须完全一致（漏一档就是两张尺）
    const keySets = [
      ['BUDGETS', Object.keys(ARCHETYPE_BUDGETS).sort()],
      ['STRATEGIES', Object.keys(ADAPTIVE_STRATEGIES).sort()],
      ['TOOL_CATEGORIES', Object.keys(ARCHETYPE_TOOL_CATEGORIES).sort()],
      ['FAMILY', Object.keys(FAMILY_REPRESENTATIVES).sort()],
      ['EXTRA_CAPS', Object.keys(ARCHETYPE_EXTRA_CAPABILITIES).sort()],
      ['NODE_CATEGORY', Object.keys(ARCHETYPE_NODE_CATEGORY).sort()],
    ] as const;
    const base = keySets[0]![1].join(',');
    const diverged = keySets.filter(([, ks]) => ks.join(',') !== base).map(([n]) => n);
    ok(diverged.length === 0 && keySets[0]![1].length === 8,
      'C2 ★六张形态表的**键集完全一致且恰 8 档**（同一把尺：漏一档即两张尺）',
      `基准 ${base}${diverged.length ? ` · 偏离：${diverged.join(',')}` : ''}`);

    // 渲染层（main 侧建议清单 + renderer 覆盖选项）——运行时模块带 Electron 依赖，此处静态点名
    const page = read('apps/worker-ant-desktop/renderer/src/pages/TaskDetailPage.tsx');
    ok(/value: 'ui', label: '界面交互'/.test(page) && /value: 'design', label: '视觉设计'/.test(page),
      'C3 renderer `TaskDetailPage` 的形态覆盖选项含 ui/design（否则新形态只能自动判、不能人工改）');
    const ipc = read('apps/worker-ant-desktop/src/main/ipc/project.ipc.ts');
    ok(/archetype: 'ui', label: '界面交互'/.test(ipc) && /archetype: 'design', label: '视觉设计'/.test(ipc),
      'C4 `project.ipc` 的 missingArchetypes 清单含 ui/design（"本项目还没跑过哪些形态"的建议面）');
  }

  // ═══ D｜六形态老行为不回归（逐值基线快照）══════════════════════════════════════════
  console.log('\n【D】六形态逐值不回归（只增两档，老六档一个字节都不许变）');
  {
    const BASE_CAPS: Record<string, string[]> = {
      code: ['chat', 'function-calling', 'code'],
      research: ['chat', 'function-calling', 'reasoning'],
      document: ['chat', 'function-calling'],
      analysis: ['chat', 'function-calling', 'reasoning'],
      configuration: ['chat', 'function-calling'],
      conversation: ['chat', 'function-calling'],
    };
    const capDiffs = LEGACY.filter((a) => deriveModelCapabilities(a).join(',') !== BASE_CAPS[a]!.join(','));
    ok(capDiffs.length === 0, 'D1 六档能力派生**逐值不变**',
      capDiffs.length ? `变：${capDiffs.map((a) => `${a}=${deriveModelCapabilities(a).join(',')}`).join(' ')}` : '逐值相同');

    const BASE_STRATEGY: Record<string, { modelStrategy: string; maxSteps: number; temperature: number; label: string }> = {
      code: { modelStrategy: 'capability-best', maxSteps: 40, temperature: 0.3, label: '编码实现' },
      research: { modelStrategy: 'cost-optimal', maxSteps: 20, temperature: 0.5, label: '调查研究' },
      document: { modelStrategy: 'balanced', maxSteps: 20, temperature: 0.7, label: '文档生成' },
      analysis: { modelStrategy: 'capability-best', maxSteps: 18, temperature: 0.3, label: '数据分析' },
      configuration: { modelStrategy: 'balanced', maxSteps: 20, temperature: 0.2, label: '配置管理' },
      conversation: { modelStrategy: 'cost-optimal', maxSteps: 10, temperature: 0.7, label: '对话交互' },
    };
    const stratDiffs = LEGACY.filter((a) => {
      const s = ADAPTIVE_STRATEGIES[a];
      const b = BASE_STRATEGY[a]!;
      return s.modelStrategy !== b.modelStrategy || s.maxSteps !== b.maxSteps
        || s.temperature !== b.temperature || s.label !== b.label;
    });
    ok(stratDiffs.length === 0, 'D2 六档自适应策略（策略/步数/温度/名）**逐值不变**',
      stratDiffs.length ? `变：${stratDiffs.join(',')}` : '逐值相同');

    const BASE_TOKENS: Record<string, number> = {
      code: 4_000_000, research: 1_200_000, document: 1_000_000,
      analysis: 2_000_000, configuration: 3_000_000, conversation: 100_000,
    };
    const budgetDiffs = LEGACY.filter((a) => ARCHETYPE_BUDGETS[a].tokens !== BASE_TOKENS[a]);
    ok(budgetDiffs.length === 0, 'D3 六档 Token 预算**逐值不变**',
      budgetDiffs.length ? `变：${budgetDiffs.join(',')}` : '逐值相同');

    const BASE_CATS: Record<string, string> = {
      code: 'readonly,write,shell,shellReadonly,control,memory,resource,media,device',
      configuration: 'readonly,write,shell,shellReadonly,control,memory,resource,media,device',
      analysis: 'readonly,write,shell,shellReadonly,control,resource,media,device',
      research: 'readonly,write,shellReadonly,control,resource,media,device',
      document: 'readonly,write,shellReadonly,control,memory,resource,media,device',
      conversation: 'readonly,control,resource,device',
    };
    const catDiffs = LEGACY.filter((a) => ARCHETYPE_TOOL_CATEGORIES[a].join(',') !== BASE_CATS[a]);
    ok(catDiffs.length === 0, 'D4 六档工具类目面**逐值不变**',
      catDiffs.length ? `变：${catDiffs.join(',')}` : '逐值相同');

    // 新形态也要守底线：四类底线齐全 + 出口/读工具够得着 + 种子 ⊆ 可用集
    const BASE_LINE = ['readonly', 'control', 'resource', 'device'];
    const baseLack = NEW.filter((a) => BASE_LINE.some((c) => !(ARCHETYPE_TOOL_CATEGORIES[a] as string[]).includes(c)));
    ok(baseLack.length === 0, 'D5 ★新形态全含四类底线（readonly/control/resource/device）',
      baseLack.length ? `缺：${baseLack.join(',')}` : '齐备');
    const seedLack: string[] = [];
    for (const a of NEW) {
      const names = availableToolNames(a);
      if (!names.includes('finalize_task')) seedLack.push(`${a}:finalize_task`);
      if (!names.includes('read_file')) seedLack.push(`${a}:read_file`);
      for (const seed of ADAPTIVE_STRATEGIES[a].priorityTools) if (!names.includes(seed)) seedLack.push(`${a}:${seed}`);
    }
    ok(seedLack.length === 0,
      'D6 ★新形态派生的可用集含出口/读工具，且 `priorityTools` 种子**逐件在档内**（推荐了调不到的工具=空转）',
      seedLack.length ? `缺：${seedLack.join(', ')}` : '全部在内');
    ok(NEW.every((a) => HEAVY_ARCHETYPES.includes(a)),
      'D7 新形态并入"重活"名单（选型不许落到随机策略上）', HEAVY_ARCHETYPES.join(','));
  }

  // ═══ E｜判型可达（新形态判得出来）+ 负标本（「方案设计」≠ 视觉设计）════════════════
  console.log('\n【E】形态判定：新档真的判得出来，且不吞既有语义');
  {
    const uiCases = [
      '把登录页的交互改成悬停高亮与点击反馈，补齐键盘操作',
      '优化任务详情页的交互体验与动效过渡',
    ];
    const designCases = [
      '统一后台的配色与版式，输出一份视觉规范',
      '评审这套界面的视觉层级与留白，给出改法',
    ];
    for (const t of uiCases) {
      const d = classifyArchetypeKeywordDetailed(t);
      ok(d?.archetype === 'ui', `E1 「${t.slice(0, 14)}…」⇒ ui`, d ? `${d.archetype}（${d.reason}）` : 'null');
    }
    for (const t of designCases) {
      const d = classifyArchetypeKeywordDetailed(t);
      ok(d?.archetype === 'design', `E2 「${t.slice(0, 14)}…」⇒ design`, d ? `${d.archetype}（${d.reason}）` : 'null');
    }
    // 负标本：不带视觉/交互词面的「设计」是规划或编码，不许被判成 design/ui
    const negatives = ['方案设计：重构订单结算模块并补测试', '设计一套数据同步方案并落地实施'];
    for (const t of negatives) {
      const d = classifyArchetypeKeywordDetailed(t);
      ok(d?.archetype !== 'design' && d?.archetype !== 'ui',
        `E3 负标本「${t.slice(0, 12)}…」⇒ 非 design/ui`, d ? `${d.archetype}（${d.reason}）` : 'null');
    }
    // 回归护栏：既有的"可观察缺陷=修复"仍优先于新规则（界面 + 报错 ⇒ code）
    const defect = classifyArchetypeKeywordDetailed('编辑资料页的交互按钮点了没反应，界面报错');
    ok(defect?.archetype === 'code', 'E4 「界面…报错」仍按可观察缺陷判 code（新规则不抢既有判据）',
      defect ? `${defect.archetype}（${defect.reason}）` : 'null');
  }

  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();

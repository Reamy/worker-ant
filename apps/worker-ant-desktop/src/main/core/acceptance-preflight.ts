/**
 * zx_20261125_2 B4「界」：**验收可满足性预检**——确定性词面 + 项目事实，只提示不改判据。
 *
 * 病根（真标本 `6fc69ab2`，2026-11-25）：自动拆解生成「`mvn clean test` rc=0、无 Failures/Errors」，
 * 而同日已确认的 C 口径是「H2 95 类全绿，D1–D3 为环境待办」（全量 rc=1 / 4F / 1106E）。
 * 子任务建出来就**不可能满足**，执行体跑到收口才发现；用户也没有一个地方能先看到这条冲突。
 *
 * 本模块的边界（刻意窄）：
 *   - **只提示**：不自动改 `acceptance_criteria`，不阻断执行；
 *   - **事实为空不出声**：项目没登记基线事实时只给 `info`（GUI 不显示），不猜红/绿；
 *   - **绝对口径**只认少量词面（全绿/rc=0/无 Failures/无 Errors），不引入 LLM。
 *
 * 事实源：`wa_projects.context_json.acceptance_facts`（项目级；由项目详情页写入）。
 */
import { randomUUID } from 'node:crypto';

export interface AcceptanceFacts {
  /** 基线是否存在已知红项（环境阻塞/已知失败）。 */
  baselineRed?: boolean;
  /** 红项/阻塞项的人读说明（如 D1/D3）。 */
  blockers?: string[];
  /** 测试环境口径（如 application-test.yml / H2）。 */
  testEnv?: string;
}

export interface AcceptancePreflight {
  level: 'none' | 'info' | 'warn';
  /** zx_20261125_3 B4：warn 的类别（绝对口径 vs 总量断言不可机检）。 */
  kind?: 'absolute' | 'vague';
  reason: string;
  phrases: string[];
}

/** 绝对口径词面——只认这几类「必须全绿」的写法，不做语义判断。 */
const ABSOLUTE_RE = /(全绿|全部通过|rc\s*=\s*0|无\s*Failures|0\s*Failures|无\s*Errors)/gi;
/**
 * **带限定**的写法：C 口径（“H2 95 类全绿 + 全量红项与基线一致 + 登记 D1-D3”）本身含“全绿”，
 * 但它已经把红项/环境写进判据，不能再当“绝对全绿”提示——否则用户改对了口径仍被黄条追着。
 */
const QUALIFIED_RE = /(与基线一致|基线红项|环境(?:项|阻塞)|C\s*口径|D\d+\s*[-–—]\s*D\d+|已登记\s*D\d+|仅\s*H2|H2\s*\d+\s*类?全绿)/i;

export function classifyAcceptanceRigidity(text: string): { absolute: boolean; phrases: string[] } {
  const phrases = [...String(text || '').matchAll(ABSOLUTE_RE)].map((m) => m[0]!.trim());
  const unique = [...new Set(phrases)];
  if (unique.length === 0) return { absolute: false, phrases: [] };
  if (QUALIFIED_RE.test(String(text || ''))) return { absolute: false, phrases: unique };
  return { absolute: true, phrases: unique };
}

/**
 * zx_20261125_3 B4「验」：**总量断言是否可机检**。
 *
 * 真标本：`方案中所有任务项均含完成标记`——执行体自写 checker 后自证“每行有标记 = 全部完成”，
 * 严格读法（全部 ✅）并不成立。本判据只问：有总量词、有完成词、但没有可执行命令/期望计数？
 * 只提示，不阻断、不改验收原文。
 */
export function classifyVagueQuantifiers(text: string): { vague: boolean; phrase: string; suggestion: string } {
  const src = String(text || '');
  const total = src.match(/(所有|全部|均|逐项|每一项|每个任务项)/);
  const done = src.match(/(完成标记|已完成|完成|通过|已落地)/);
  if (!total || !done) return { vague: false, phrase: '', suggestion: '' };
  if (/(grep|python|脚本|命令|>=|==|\d+\s*(?:个|条|项|行|次))/.test(src)) {
    return { vague: false, phrase: total[0], suggestion: '' };
  }
  return {
    vague: true,
    phrase: total[0],
    suggestion: `总量断言「${total[0]}」没有可执行命令与期望计数；建议写成 \`grep -c '✅' <文件> = <N>\` 或给出一段可复跑的 checker 命令。`,
  };
}

function normalizeFacts(raw: unknown): AcceptanceFacts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const blockers = Array.isArray(o.blockers) ? o.blockers.filter((b): b is string => typeof b === 'string' && b.trim().length > 0) : [];
  const baselineRed = o.baselineRed === true || blockers.length > 0;
  if (!baselineRed && blockers.length === 0 && typeof o.testEnv !== 'string') return null;
  return {
    baselineRed,
    blockers,
    ...(typeof o.testEnv === 'string' && o.testEnv.trim() ? { testEnv: o.testEnv.trim() } : {}),
  };
}

/** 从项目行读事实；读不到/坏值 ⇒ null（不猜、不补 0）。 */
export function readAcceptanceFacts(
  db: { prepare(sql: string): { get(...args: unknown[]): unknown } },
  projectId: string,
): AcceptanceFacts | null {
  try {
    const row = db.prepare('SELECT context_json FROM wa_projects WHERE id = ?').get(projectId) as { context_json?: string | null } | undefined;
    if (!row) return null;
    const ctx = JSON.parse(row.context_json || '{}') as Record<string, unknown>;
    return normalizeFacts(ctx.acceptance_facts);
  } catch {
    return null;
  }
}

/** 把事实渲染成拆解提示词的一段；空事实返回空串（提示词逐字回到旧版）。 */
export function formatAcceptanceFactsForPrompt(facts: AcceptanceFacts | null): string {
  if (!facts) return '';
  const lines = [
    '项目已登记的验收事实（来自项目详情页）：',
    `- 基线：${facts.baselineRed ? '存在已知红项' : '未登记红项'}`,
    ...((facts.blockers ?? []).length > 0 ? [`- 阻塞项：${(facts.blockers ?? []).join('；')}`] : []),
    ...(facts.testEnv ? [`- 测试环境：${facts.testEnv}`] : []),
    '**硬规则**：子任务的验收标准必须与本机可执行口径一致；若上面登记了基线红项/环境阻塞，**不得**把验收写成“全绿 / rc=0 / 无 Failures / 无 Errors”，应写成可执行的 C 口径（例如“H2 95 类全绿，全量红项与基线一致并登记 D1–D3”）或明确环境前置。',
  ];
  return lines.join('\n');
}

/** 纯判据：绝对口径 + 已知红项 ⇒ warn；事实为空/无红项 ⇒ 不告警。 */
export function acceptancePreflight(input: { acceptance: string; facts: AcceptanceFacts | null }): AcceptancePreflight {
  const rigid = classifyAcceptanceRigidity(input.acceptance);
  if (rigid.absolute) {
    if (!input.facts) return { level: 'info', kind: 'absolute', reason: '未登记项目验收事实，未判定可满足性', phrases: rigid.phrases };
    if (!input.facts.baselineRed) return { level: 'none', kind: 'absolute', reason: '项目未登记基线红项', phrases: rigid.phrases };
    const blockers = (input.facts.blockers ?? []).length > 0 ? (input.facts.blockers ?? []).join('；') : '项目登记了基线红项';
    return {
      level: 'warn', kind: 'absolute',
      reason: `验收含绝对口径（${rigid.phrases.join('、')}），但项目已登记基线红项：${blockers}。开工前请改口径或准备环境；系统不会自动改验收标准。`,
      phrases: rigid.phrases,
    };
  }
  const vague = classifyVagueQuantifiers(input.acceptance);
  if (vague.vague) {
    return { level: 'warn', kind: 'vague', reason: vague.suggestion, phrases: [vague.phrase] };
  }
  return { level: 'none', reason: '验收不含绝对全绿口径或不可机检的总量断言', phrases: [] };
}

/** 需要写进 `context_json.acceptance_preflight` 的形状（GUI 只读这个键）。 */
export interface AcceptancePreflightRecord extends AcceptancePreflight {
  acceptance: string;
  checkedAt: string;
}

/**
 * 任务开工前跑一次预检：命中 warn 写 `context_json.acceptance_preflight` + 一条 system 会话；
 * 不再命中则清掉旧键（用户改了事实/验收后，提示应消失）。只提示，不阻断。
 */
export function applyAcceptancePreflight(
  db: {
    prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown };
  },
  taskId: string,
  projectId: string,
): AcceptancePreflightRecord | null {
  try {
    const row = db.prepare('SELECT acceptance_criteria, context_json FROM wa_tasks WHERE id = ?').get(taskId) as
      | { acceptance_criteria?: string | null; context_json?: string | null }
      | undefined;
    if (!row) return null;
    const acceptance = String(row.acceptance_criteria || '').trim();
    if (!acceptance) return null;
    const pre = acceptancePreflight({ acceptance, facts: readAcceptanceFacts(db, projectId) });
    const ctx = JSON.parse(row.context_json || '{}') as Record<string, unknown>;
    const prev = ctx.acceptance_preflight as { acceptance?: string; level?: string } | undefined;
    if (pre.level !== 'warn') {
      if (ctx.acceptance_preflight) {
        delete ctx.acceptance_preflight;
        db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
      }
      return null;
    }
    const record: AcceptancePreflightRecord = { ...pre, acceptance, checkedAt: new Date().toISOString() };
    ctx.acceptance_preflight = record;
    db.prepare('UPDATE wa_tasks SET context_json = ? WHERE id = ?').run(JSON.stringify(ctx), taskId);
    // 同一条验收已在提示过 ⇒ 不重复刷会话；验收文本变了才再提示一次。
    if (prev?.acceptance !== acceptance || prev?.level !== 'warn') {
      try {
        db.prepare(
          "INSERT INTO wa_task_conversations (id, task_id, role, content, token_count, created_at) VALUES (?, ?, 'system', ?, 0, datetime('now'))",
        ).run(randomUUID(), taskId, `[验收预检] ${pre.reason}`);
      } catch { /* 会话表缺失不阻断预检 */ }
    }
    return record;
  } catch {
    return null;
  }
}

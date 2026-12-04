/**
 * zx_20261201_1 S7（F13 一句话编译 / F14 三形态同源）——**"一句话进、一份成果出"的收口**。
 *
 * 病根（方案 §4 G6）：端上说的是一句话，落到账上却常常"说不清要什么、怎么算成、在哪儿交"，
 *   于是任务跑完也不知道算不算完成；而同一份成果在耳机里念成长篇、在手机屏上塞满路径、
 *   在账本里又换一种说法——**三处各剪一次**，用户看到三件事。
 *
 * 三条纪律（方案 §10 S7 判据 1/3 逐条对应）：
 *   ① **四要素齐全**：描述 / 验收 / 承载端 / 可逆性，缺一即**说出缺什么**（`missing`），
 *      **不许替用户编验收标准**（"你觉得行就行"不是验收标准）。
 *   ② **不可逆 ⇒ 草稿态**：编译产物带 `draft:true`，必须经确认才可执行（判据 2 的反证：
 *      直接执行即失败——执行方只认 `draft:false`）。
 *   ③ **三形态同源**：`shapeFor()` 是**唯一**的剪裁实现；耳（≤上限字数）/ 屏（不含文件路径）/
 *      账（完整但同样剪裁）都从**同一份摘要**剪出来，不各写一套。
 */

/** 四个要素的键（缺一个都要能点名，故用常量表而不是散落的字符串）。 */
export const DELIVERABLE_ELEMENTS = ['description', 'acceptance', 'carrier', 'reversibility'] as const;
export type DeliverableElement = (typeof DELIVERABLE_ELEMENTS)[number];

/** 要素人话名（缺项提示直接用这个，不各写一句）。 */
export const DELIVERABLE_ELEMENT_LABEL: Record<DeliverableElement, string> = {
  description: '要做的事',
  acceptance: '怎样算成',
  carrier: '交付到哪一端',
  reversibility: '可不可逆',
};

/** 承载端（端形态或桌面；与 S6 的投递目标同域）。 */
export const DELIVERABLE_CARRIERS = ['ear', 'screen', 'desk'] as const;
export type DeliverableCarrier = (typeof DELIVERABLE_CARRIERS)[number];

export function isDeliverableCarrier(v: unknown): v is DeliverableCarrier {
  return typeof v === 'string' && (DELIVERABLE_CARRIERS as readonly string[]).includes(v);
}

/** 编译输入（一句话 + 已知的三件事；缺的就**缺着**，不猜）。 */
export interface CompileInput {
  /** 用户原话（描述的唯一来源）。 */
  utterance?: unknown;
  /** 验收标准（**只能来自用户**；没给就是没给）。 */
  acceptance?: unknown;
  /** 承载端（用户选/规则定；没定就是没定）。 */
  carrier?: unknown;
  /** 可逆性（`reversible` / `irreversible`；拿不准就不填 —— 拿不准按不可逆处理）。 */
  reversibility?: unknown;
}

export interface DeliverableDraft {
  description: string;
  acceptance: string;
  carrier: DeliverableCarrier;
  irreversible: boolean;
}

export type CompileResult =
  | {
      ok: true;
      draft: DeliverableDraft;
      /** 不可逆 ⇒ 必须经确认：执行方只认 `draft:false`（判据 2）。 */
      draft_state: boolean;
      summary: string;
    }
  | {
      ok: false;
      /** 缺了哪些要素（**点名**，不笼统说"信息不足"）。 */
      missing: DeliverableElement[];
      /** 给人看的一句话：缺什么就直接说出来（判据 1）。 */
      message: string;
    };

function str(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}

/**
 * 编译一句话：四要素齐全才出产物，否则**如实说缺什么**。
 *
 * 可逆性空缺的处理：**按不可逆**（`irreversible=true` + `draft_state=true`）。
 *   理由：把"拿不准"放行成可执行，是这套系统里最贵的一种错（方案 §13.2）。
 *   ⚠ 这不等于"替用户填了可逆性"——`missing` 里仍会点名 `reversibility`。
 */
export function compileDeliverable(input: CompileInput): CompileResult {
  const description = str(input.utterance);
  const acceptance = str(input.acceptance);
  const carrier = input.carrier;
  const rev = str(input.reversibility).toLowerCase();

  const missing: DeliverableElement[] = [];
  if (!description) missing.push('description');
  // 验收标准不编：用户没给就是缺。
  if (!acceptance) missing.push('acceptance');
  if (!isDeliverableCarrier(carrier)) missing.push('carrier');
  const revKnown = rev === 'reversible' || rev === 'irreversible';
  if (!revKnown) missing.push('reversibility');

  if (missing.length > 0 && missing.some((m) => m === 'description' || m === 'acceptance' || m === 'carrier')) {
    // 缺"做事三要素"里的任何一个 ⇒ 不出产物（只有可逆性缺可以带着草稿往下走）。
    const names = missing.map((m) => DELIVERABLE_ELEMENT_LABEL[m]).join('、');
    return { ok: false, missing, message: `还差：${names}。补齐再说，我不替你编。` };
  }

  const irreversible = rev === 'irreversible' || !revKnown;
  const draft: DeliverableDraft = {
    description,
    acceptance,
    carrier: carrier as DeliverableCarrier,
    irreversible,
  };
  // 只有"四要素齐全 ∧ 可逆"才是可执行态；不可逆/可逆性未知 ⇒ 草稿态。
  const draftState = missing.length > 0 || irreversible;
  return {
    ok: true,
    draft,
    draft_state: draftState,
    summary: `${DELIVERABLE_ELEMENT_LABEL.description}：${description}；${DELIVERABLE_ELEMENT_LABEL.acceptance}：${acceptance}`,
  };
}

/** 执行方的前置判据：草稿态一律不许执行（判据 2 的机器可检形态）。 */
export function canExecute(r: CompileResult): boolean {
  return r.ok && !r.draft_state;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 三形态同源（F14）——**同一份摘要、三种剪裁**
 * ══════════════════════════════════════════════════════════════════════════ */

export type DeliverableShape = 'ear' | 'screen' | 'ledger';

/** 耳形态字数上限（口播上限之下再留余量：屏上的摘要 ≠ 口播全文）。 */
export const SHAPE_EAR_MAX_CHARS = 80;

/** 路径样式：`/a/b`、`~/x`、`C:\x`、`data/x/y.png`——屏形态不许出现（判据 3）。 */
const PATH_LIKE = /(?:^|[\s(（])(?:[A-Za-z]:[\\/]|~?\/|\.{1,2}\/)?(?:[\w.\-]+\/)*[\w.\-]+\.(?:png|jpe?g|gif|webp|md|txt|pdf|docx?|xlsx?|csv|json|zip|log)\b/g;

/** 去路径：把"文件路径"换成人话「附件」（**同一份摘要**，不是另写一段）。 */
export function stripPaths(text: string): string {
  return String(text ?? '')
    .replace(PATH_LIKE, ' 附件')
    .replace(/\s+/g, ' ')
    .replace(/(\s*附件\s*)+/g, '（见附件）')
    .trim();
}

/** 截断（与 `tts-out.planSpeech` 同一口径：上限是硬上限，省略号占位）。 */
function clip(text: string, maxChars: number): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= maxChars) return t;
  const keep = Math.max(0, maxChars - 2);
  return `${t.slice(0, keep)}……`;
}

/**
 * **三形态同源**的唯一剪裁函数（判据 3 的落点）。
 *
 *   · `ear`    ——≤ `SHAPE_EAR_MAX_CHARS` 字（耳机只念一句）；
 *   · `screen` ——去路径（手机上点不开本机路径，写出来只会让人以为"该点它"）+ ≤ 300 字；
 *   · `ledger` ——完整摘要（仍去路径，账本要的是**说法**而不是磁盘坐标）。
 *
 * 三者**输入同一份 `summary`**；差别只在剪裁参数 → 不会出现"三处各说一件事"。
 */
export function shapeFor(shape: DeliverableShape, summary: string): string {
  const base = stripPaths(summary);
  if (shape === 'ear') return clip(base, SHAPE_EAR_MAX_CHARS);
  if (shape === 'screen') return clip(base, 300);
  return clip(base, 2000);
}

/** 同一份摘要的三形态一次出齐（装配层一次算好，避免各处各剪一次）。 */
export function shapeAll(summary: string): Record<DeliverableShape, string> {
  return {
    ear: shapeFor('ear', summary),
    screen: shapeFor('screen', summary),
    ledger: shapeFor('ledger', summary),
  };
}

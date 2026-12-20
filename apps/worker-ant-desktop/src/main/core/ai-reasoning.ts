/**
 * 推理模型 CoT 流式上屏（PLAN_zx_20260903_cot Phase 1）
 * **＋ thinking 模式的请求侧兼容**（zx_20260923 M2 / G1）。
 *
 * 背景：DeepSeek R1 等推理模型在 chat-completions SSE 里通过 `choices[0].delta.reasoning_content`
 * 返回思考过程（CoT），但 @ai-sdk/openai 的 chat-completions 解析只读 `delta.content`（产出 text-delta），
 * `reasoning_content` 在 provider 适配层被丢弃——故思考过程需在原始 SSE 层旁路提取。
 *
 * ## 从"只读一半"到"读写都在这一处"（M2-b）
 *
 * 上面那件事只治了**响应侧**。服务端另有一条**请求侧**的硬要求，本仓此前**一个字都没做**：
 * 标本 `a290ae2b` 上服务端逐字判过 ——
 * `The \`reasoning_content\` in the thinking mode must be passed back to the API.`
 * 于是"同一件兼容"被拆成两半、各落一处：主聊天路只做展示提取（不回传），旁路 `createSafeProvider`
 * 只删 `tool_choice`（不提取、不回传）。本模块把两半合回一处：`backfillReasoningContent` 负责回传。
 *
 * ## 探针（M2-a）：只坐实"形状"，正文一个字不落盘
 *
 * "哪一次请求触发它"**离线坐实不了**：失败前一次与失败那一次的形状逐项相同（都是
 * `assistant(文本) → [工具调用] → tool 结果`），且 `wa_task_conversations.tool_calls` 列全表为空、
 * 连"带没带 tool_calls"都只能从 `[工具调用]` 系统行反推。故落一份**脱敏形状指纹**（长度 + 前 8 位哈希），
 * 供真机回填时把"成功那几次"与"失败那一次"摊开对比。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 一回合 = 一次流式响应里模型产出的东西：正文（对齐用）+ 思考（回填用）。 */
export interface ReasoningTurn {
  text: string;
  reasoning: string;
  /**
   * zx_20261210_7：本回合产物的**稳定身份键**（tool_call id 串 / 正文哈希）。
   * 有键 ⇒ 按身份回填（交错安全，不受 pro/flash 混跑或续跑影响）；
   * 无键（旧调用/测试）⇒ 退回位置对齐（条数不等时不补）。
   */
  key?: string;
}

/**
 * 出网 assistant 消息的身份键：优先 tool_call id（排序去重），否则正文哈希。
 * 与捕获侧 `ReasoningTurn.key` **同源同形**（同一套 `tc:` / `txt:` 前缀与拼接规则）。
 */
export function reasoningKeyOfMessage(m: Record<string, unknown>): string {
  const tcs = Array.isArray(m.tool_calls) ? (m.tool_calls as Array<Record<string, unknown>>) : [];
  const ids = tcs
    .map((tc) => (tc && typeof tc.id === 'string' ? tc.id : ''))
    .filter((x): x is string => x.length > 0);
  if (ids.length) return 'tc:' + [...new Set(ids)].sort().join(',');
  const content = typeof m.content === 'string' ? m.content : '';
  return content ? 'txt:' + sha8(content) : '';
}

/**
 * 把**本回合累计的** `reasoning_content` 回填进**出网请求体**的 assistant 消息（返回是否改动）。
 *
 * ## 为什么"按身份"而不是"按位置"（zx_20261210_7 根治 zx_20261209_1 S4 回归）
 * S4「步级模型路由」把同一 run 拆成 **pro（deepseek-flash，thinking）/ flash（deepseek-chat，
 * 非 thinking）两个 provider**，各有自己的 `turns`。位置回填（第 k 回合↔第 k 条 assistant）只在
 * **单 provider** 时成立；混跑时 pro 请求的历史里混着 flash 产出的 assistant 消息，位置整体错位 ⇒
 * reasoning 贴错/漏贴 ⇒ deepseek thinking 端点回
 * `400 The reasoning_content ... must be passed back`（2026-12-10 b25f02bb：asst=3 但 pro 仅 2 回合）。
 *
 * 本实现：每个 assistant 消息按 `tool_call id`（或正文哈希）算稳定键，与回合的键逐一匹配 ⇒
 * **pro 的 reasoning 精确落回它自己的 pro 消息**；flash 消息无键、天然不被动到。交错/续跑都安全。
 *
 * 兼容：回合全无 `key`（旧调用 / rr 直接构造的 turns）⇒ 退回旧位置语义（条数不等则一条都不补）。
 * 只回填**确实产出过 reasoning 的回合**——非 thinking 模型永不产出 `reasoning_content`，零改动。
 * 每次请求都重新回填（SDK 持有 messages，我们只改**出网那一份**），既必要又幂等。
 */
export function backfillReasoningContent(body: unknown, turns: readonly ReasoningTurn[]): boolean {
  if (!turns.length) return false;
  if (!body || typeof body !== 'object') return false;
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return false;
  const asst: Array<Record<string, unknown>> = [];
  for (const raw of messages) {
    if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).role === 'assistant') {
      asst.push(raw as Record<string, unknown>);
    }
  }
  let changed = false;

  // ① 身份模式：所有回合都带 key ⇒ 按 tool_call id / 正文哈希精确匹配（交错安全）。
  if (turns.every((t) => typeof t.key === 'string' && t.key.length > 0)) {
    const byKey = new Map<string, string>();
    for (const t of turns) if (t.key && t.reasoning) byKey.set(t.key, t.reasoning);
    if (byKey.size === 0) return false;
    for (const msg of asst) {
      if (msg.reasoning_content !== undefined) continue; // 已有 ⇒ 不覆盖
      const k = reasoningKeyOfMessage(msg);
      if (!k) continue;
      const r = byKey.get(k);
      if (r) { msg.reasoning_content = r; changed = true; }
    }
    return changed;
  }

  // ② 位置模式（旧调用/测试，无 key）：条数不等则不补（避免部分回填），相等则按序补。
  if (turns.length !== asst.length) return false;
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!turn?.reasoning) continue;
    const msg = asst[i];
    if (!msg) continue;
    if (msg.reasoning_content !== undefined) continue; // 服务端/SDK 自己带了 ⇒ 不覆盖
    msg.reasoning_content = turn.reasoning;
    changed = true;
  }
  return changed;
}

/**
 * M2-a 探针的落点。`dir` **由调用方注入**（本模块不自行解析 dataDir——与 `deliverable-lifecycle` 同款纪律，
 * 保持可被 rr 直跑真实现）。不传 `probe` = 探针关，无隐藏默认开关。
 */
export interface ReasoningProbe {
  dir: string;
  /** 一份 = 一次 run（真源：调用方给 `taskId`） */
  tag: string;
}

/** 进程内已为哪些 tag 截断过（一个 Electron 主进程 ≈ 一次 run 周期 ⇒ 这就是"随 run 清理"） */
const probeTruncated = new Set<string>();
/** 进程内已写 `capped` 终止行的 tag（避免每次请求都再 stat / 再写）。 */
const probeCapped = new Set<string>();

/**
 * zx_20261220_5 S3：探针每行只保留**首 4 + 尾 24** 条消息的形状（共 28；首部保 system、尾部保最近工具交互），
 * 并另记 `messagesTotal` / `messagesOmitted`。旧实现每请求写全量 messages ⇒ 随步数 O(n²) 膨胀
 * （真盘 32 MB / 661 行 ≈ 48 KB/行）。
 */
export const PROBE_MESSAGE_KEEP = 28;
const PROBE_MESSAGE_HEAD = 4;
/** 单任务探针文件上限：2 MB（含一条 `capped` 终止行；写前按预计字节判，超限即停写）。 */
export const PROBE_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** 有界截取消息数组（不修改入参）：≤ 上限原样；否则首 4 + 尾 24，返回总条数/省略条数。 */
export function trimProbeMessages<T>(messages: readonly T[]): { kept: T[]; total: number; omitted: number } {
  const total = messages.length;
  if (total <= PROBE_MESSAGE_KEEP) return { kept: messages.slice(), total, omitted: 0 };
  const tail = PROBE_MESSAGE_KEEP - PROBE_MESSAGE_HEAD;
  return {
    kept: [...messages.slice(0, PROBE_MESSAGE_HEAD), ...messages.slice(total - tail)],
    total,
    omitted: total - PROBE_MESSAGE_KEEP,
  };
}

/**
 * zx_20261220_5 S3：探针落盘（导出供受控回归直跑）。有界：
 *   · 单文件超过 `PROBE_FILE_MAX_BYTES` 前写一条 `{phase:'capped', reason:'file_size_cap'}` 后停写；
 *   · 首写仍 `w`（一次 run 周期重置；与旧行为一致）。
 */
export function writeProbeEntry(probe: ReasoningProbe, entry: Record<string, unknown>): void {
  try {
    if (probeCapped.has(probe.tag)) return;
    const file = path.join(probe.dir, `${probe.tag}.jsonl`);
    const first = !probeTruncated.has(probe.tag);
    if (first) { probeTruncated.add(probe.tag); fs.mkdirSync(probe.dir, { recursive: true }); }
    const line = JSON.stringify(entry) + '\n';
    if (!first) {
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* 文件不在 ⇒ 交给 append */ }
      if (size + Buffer.byteLength(line, 'utf8') > PROBE_FILE_MAX_BYTES) {
        probeCapped.add(probe.tag);
        try {
          fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), phase: 'capped', reason: 'file_size_cap' }) + '\n', { flag: 'a' });
        } catch { /* 终止行写不进也不阻断 */ }
        return;
      }
    }
    fs.writeFileSync(file, line, { flag: first ? 'w' : 'a' });
  } catch { /* 探针只做见证，绝不阻断执行 */ }
}

const sha8 = (s: string): string => crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);

/**
 * 请求体形状指纹（**脱敏**：只记长度与前 8 位哈希，正文一字不落盘）。
 *
 * 要坐实的那件事——"失败那一次的 assistant 消息与成功那几次差在哪"——恰好全在这个指纹里：
 * `hasReasoningContent` / `toolCalls` / `contentLen` 三项并列，就足以把形状差摊开。
 * zx_20261220_5 S3：`messages` 只保留有界首尾窗口，另带 `messagesTotal` / `messagesOmitted`。
 */
export function requestShape(body: unknown, turns: readonly ReasoningTurn[]): Record<string, unknown> {
  const src = (body ?? {}) as Record<string, unknown>;
  const list = Array.isArray(src.messages) ? src.messages : [];
  const trimmed = trimProbeMessages(list);
  return {
    model: src.model,
    toolChoice: 'tool_choice' in src,
    backfilledTurns: turns.length,
    messagesTotal: trimmed.total,
    messagesOmitted: trimmed.omitted,
    messages: trimmed.kept.map((raw) => {
      const m = (raw ?? {}) as Record<string, unknown>;
      const content = typeof m.content === 'string' ? m.content : '';
      const rc = typeof m.reasoning_content === 'string' ? m.reasoning_content : '';
      return {
        role: m.role,
        contentLen: content.length,
        contentSha8: content ? sha8(content) : '',
        hasReasoningContent: m.reasoning_content !== undefined,
        reasoningLen: rc.length,
        toolCalls: Array.isArray(m.tool_calls) ? m.tool_calls.length : 0,
      };
    }),
  };
}

/**
 * zx_20261214_3 B2（M18）：出站 `messages` 的工具调用配对守卫。
 *
 * 病根（真标本 S2 step 44）：模型给 `edit_file` 传了驼峰参数 ⇒ 工具 execute 抛错 ⇒ AI SDK 没发出
 *   tool-result ⇒ 历史里只有 assistant `tool_calls` 而无对应 tool 消息 ⇒ 下一轮端点 400
 *   `An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'`。
 * 本纯函数只补不改：对每个 assistant 的 `tool_calls`，检查其后**紧邻的** tool 消息是否齐备；
 *   缺哪个 id 就在现有 tool 消息之后补一条合成的错误占位 tool 消息（保持既有顺序与合法配对不动）。
 *   返回 `repaired` = 补入的占位条数；无改动时原样返回输入对象（调用方可按 `repaired > 0` 决定是否重编码）。
 */
export function repairToolCallHistory(messages: unknown): { messages: unknown; repaired: number } {
  if (!Array.isArray(messages)) return { messages, repaired: 0 };
  const out: unknown[] = [];
  let repaired = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    out.push(msg);
    const m = msg as Record<string, unknown> | null | undefined;
    if (!m || typeof m !== 'object' || m.role !== 'assistant') continue;
    const tcs = Array.isArray(m.tool_calls) ? (m.tool_calls as Array<Record<string, unknown>>) : [];
    if (tcs.length === 0) continue;
    const needed: string[] = [];
    for (const tc of tcs) {
      const id = tc && typeof tc === 'object'
        ? (typeof tc.id === 'string' ? tc.id : typeof tc.toolCallId === 'string' ? tc.toolCallId : '')
        : '';
      if (id && !needed.includes(id)) needed.push(id);
    }
    if (needed.length === 0) continue;
    const present = new Set<string>();
    let j = i + 1;
    for (; j < messages.length; j++) {
      const nxt = messages[j] as Record<string, unknown> | null | undefined;
      if (!nxt || typeof nxt !== 'object' || nxt.role !== 'tool') break;
      out.push(nxt);
      const id = typeof nxt.tool_call_id === 'string' ? nxt.tool_call_id : typeof nxt.toolCallId === 'string' ? nxt.toolCallId : '';
      if (id) present.add(id);
    }
    for (const id of needed) {
      if (present.has(id)) continue;
      out.push({ role: 'tool', tool_call_id: id, content: JSON.stringify({ error: '工具未返回结果（已补记错误占位）' }) });
      repaired++;
    }
    i = j - 1;
  }
  return { messages: repaired > 0 ? out : messages, repaired };
}

export function createReasoningAwareFetch(options: {
  /**
   * 思考过程**上屏**回调。**它只管上屏**——不给也照样累计回合、照样回填。
   *
   * ⚠ 初版把"响应侧包装"整个挂在这个回调上（"不要上屏就不解析"），是**错的**：
   * 回填要的是"这一回合产出了什么"，与"要不要给人看"是两件事。主聊天路恰好两者都要，
   * 才让这个耦合一直没露头——而它一旦露头就是"上屏关掉 ⇒ 回传静默失效"（正是本轮的病形）。
   */
  onReasoningDelta?: (text: string) => void;
  baseFetch?: typeof fetch;
  probe?: ReasoningProbe;
}): typeof fetch {
  const base = options.baseFetch ?? globalThis.fetch;
  const decoder = new TextDecoder();
  /**
   * 本实例生命周期内产出的回合（按序）。**实例的生命周期 = 一次 `streamText` 调用**（provider 由
   * `executeTask` 每次执行现造），故这个数组正好覆盖"一次多步工具循环"里的全部回合。
   */
  const turns: ReasoningTurn[] = [];

  return async function reasoningAwareFetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> {
    // ── 请求侧（M2-b/M2-c）：`tool_choice` 删除 + `reasoning_content` 回填 —— 两半兼容的唯一落笔口 ──
    if (init?.body && typeof init.body === 'string') {
      try {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        let dirty = false;
        if (body.tool_choice !== undefined) { delete body.tool_choice; dirty = true; }
        if (backfillReasoningContent(body, turns)) dirty = true;
        // zx_20261214_3 B2（M18）：出站工具调用配对守卫（fail-open，绝不阻断请求）。
        try {
          const repaired = repairToolCallHistory(body.messages);
          if (repaired.repaired > 0) { body.messages = repaired.messages; dirty = true; }
        } catch { /* 守卫异常 ⇒ 原样透传 */ }
        if (options.probe) writeProbeEntry(options.probe, { at: new Date().toISOString(), phase: 'request', ...requestShape(body, turns) });
        if (dirty) init = { ...init, body: JSON.stringify(body) };
      } catch { /* body 非 JSON ⇒ 原样透传 */ }
    }

    const res = await base(input, init);
    // 探针响应侧：**只在出错时**读（`clone()` 取副本，不动 SDK 要读的那条支路）
    if (options.probe && res.status >= 400) {
      const probe = options.probe;
      void res.clone().text()
        .then((t) => writeProbeEntry(probe, { at: new Date().toISOString(), phase: 'response', status: res.status, error: t.slice(0, 500) }))
        .catch(() => {});
    }
    if (!res.body) return res; // 无 body（非流式/错误）直接透传

    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    // zx_20261210_5 S2「恒」：abort 必须能到底层 body。
    //   旧实现只把 `init`（含 signal）转给底座 fetch，body 建立后若服务端不再吐字节，
    //   `reader.read()` 会一直挂着 ⇒ `pull` 不 settle ⇒ 下游 `for await` 永不返回 ⇒
    //   执行体到不了 `finally`（`abort_not_observed`），看门狗只能判孤儿。
    //   这里把 signal 直接接到 `reader.cancel()`：中止即收束 body，让 pull 以 done 结束、流关闭，
    //   执行体随既有 `controller.signal.aborted` 分支收尾。
    const abortSignal = init?.signal ?? null;
    let abortWired = false;
    /** 收尾时摘掉监听器——否则一步一个 fetch 会在同一个 run 的 signal 上越积越多（长任务泄漏）。 */
    const cleanupAbort = (): void => {
      if (abortSignal && abortWired) { try { abortSignal.removeEventListener('abort', cancelReader); } catch { /* ignore */ } abortWired = false; }
    };
    const cancelReader = (): void => { cleanupAbort(); void reader.cancel().catch(() => { /* 已断/已关的 cancel 不抛 */ }); };
    if (abortSignal) {
      if (abortSignal.aborted) cancelReader();
      else { abortSignal.addEventListener('abort', cancelReader, { once: true }); abortWired = true; }
    }
    // 旁路解析的跨 chunk 行缓冲（仅保留不完整尾行，避免长回复内存累积）
    let buf = '';
    // 本回合的产出（正文用于与下一条 assistant 消息对齐，思考用于回填）
    let turnText = '';
    let turnReasoning = '';
    /** zx_20261210_7：本回合产出的 tool_call id 集合（用于身份键，交错安全回填）。 */
    const turnToolIds: string[] = [];
    /** 见过 `choices` 才算"真产出了一回合"——错误体/非流式 JSON 不占位，否则后续对齐会整体错位一位 */
    let sawChoices = false;

    // 手动 ReadableStream：pull 在下游( SDK )请求数据时拉取原始 body 并原样转发；
    // 每次转发前旁路解析已完成的 SSE data 行，提取 reasoning_content。
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = await reader.read().catch((err: unknown) => { cleanupAbort(); controller.error(err); return null; });
        if (chunk === null) return;
        if (chunk.done) {
          cleanupAbort();
          // ⚠ 在 `close()` **之前**入账：下游拿到 done 就会去发下一轮请求，那一轮要读这份 turns
          if (sawChoices) {
            // zx_20261210_7：身份键（与 `reasoningKeyOfMessage` 同源同形）——tool_call id 优先，否则正文哈希。
            const key = turnToolIds.length ? 'tc:' + [...turnToolIds].sort().join(',') : (turnText ? 'txt:' + sha8(turnText) : '');
            turns.push({ text: turnText, reasoning: turnReasoning, ...(key ? { key } : {}) });
          }
          controller.close();
          return;
        }
        // 透传：原始字节原样给下游（不重编码、不重排）
        controller.enqueue(chunk.value);
        // 旁路：解码 + 按行累积 + 提取 reasoning_content
        buf += decoder.decode(chunk.value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const payload = t.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const obj = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown; tool_calls?: Array<{ id?: unknown }> } }> };
            if (!obj?.choices) continue;
            sawChoices = true;
            const delta = obj.choices[0]?.delta;
            const r = delta?.reasoning_content;
            if (typeof r === 'string' && r) { turnReasoning += r; options.onReasoningDelta?.(r); }
            const c = delta?.content;
            if (typeof c === 'string' && c) turnText += c;
            // zx_20261210_7：收集本回合 tool_call id（并行调用多个、首个分片带 id）——身份键用。
            if (Array.isArray(delta?.tool_calls)) {
              for (const tc of delta.tool_calls) {
                if (tc && typeof tc.id === 'string' && tc.id && !turnToolIds.includes(tc.id)) turnToolIds.push(tc.id);
              }
            }
          } catch { /* 非 JSON 或解析失败静默（不影响透传） */ }
        }
      },
      // SDK abort（如 agent 中断）→ 取消原始 body 读取，避免泄漏/挂起
      cancel(reason?: unknown) {
        cleanupAbort();
        void reader.cancel(typeof reason === 'string' ? reason : undefined).catch(() => { /* 已断/已关的 cancel 不抛 */ });
      },
    });

    return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

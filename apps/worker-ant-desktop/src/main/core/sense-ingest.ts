/**
 * zx_20261201_1 S2（F3 感官上行 / F4 按需之眼）——**端的感知上行唯一入口**。
 *
 * 病根（方案 §4 G2）：门外端只能"说一句意图"或"交一件任务"，**没有回传感官的通道**；
 *   眼镜看得见、耳机听得到，但这些**到不了本机**，于是"端是感官"只是宣传语。
 *
 * 本模块收**两路**（口径见方案 §7 F3）：
 *   · `audio`——一段语音件（S2-a 音频上行先行：收一条 → 交给转写链 → 进上下文）；
 *   · `frame`——一张/几张画面（S2-b 视觉上行：会话级按需 1–3 帧，`look()` 触发）。
 *
 * 五条护栏（每一条都在下面的代码里有一处判据，不是两处各写一遍）：
 *   ① **默认关**：能力 `sense_uplink` 默认不授（`DEFAULT_TERMINAL_CAPABILITIES` 不含它）；
 *      没这项能力 ⇒ 403 `capability_not_granted` **并留痕**（拒绝 ≠ 静默）。
 *   ② **按量**：音频秒数/分钟、帧数/分钟、每日字节数三道上限，超了就是 429 `over_budget`，
 *      且**不落附件**（否则账上会多一件"没被接收的幽灵件"）。
 *   ③ **按隐私**：原始捕获只落 `data/sense/<UTC 日期>/`，**永不**直接写 `data/attachments/`；
 *      被任务采用时由调用方**复制**过去再登记附件（本模块不做这件事，也做不了）。
 *   ④ **可回收**：`cleanup()` 清 `sense.retention_hours`（默认 24h）之前的件，**只碰**自己的根。
 *   ⑤ **不后台采集**：本模块**没有**定时器、没有长连；每一次 `ingest`/`look` 都是端显式发起的一跳。
 *
 * 为什么把 fs / 时钟 / 审计都做成注入面：受控回归要能**直跑真实现**（承 `external-grant.ts` 范式），
 *   不真写盘、不真等墙钟、也不真起库。生产装配在 `main/index.ts`（本模块零 electron）。
 */

import type { VoiceIntakeOutcome } from './voice-intake.js';

/** 上行通道（与 `shared-types/terminals.ts` 的 `END_CHANNELS` 对齐：采集两路）。 */
export const SENSE_CHANNELS = ['audio', 'frame'] as const;
export type SenseChannel = (typeof SENSE_CHANNELS)[number];

export function isSenseChannel(v: unknown): v is SenseChannel {
  return typeof v === 'string' && (SENSE_CHANNELS as readonly string[]).includes(v);
}

/**
 * 预算与护栏**默认值**——真源只此一处（方案 §10 S2 判据 7 逐个点名）。
 * 装配层可用 `SENSE_DEFAULTS` 覆盖（`sense.*` 配置键），但**键名**不另立一套。
 */
export interface SenseLimits {
  /** 每端每分钟最多收几张帧（按形制派生，见 `framesPerMinForKind`）。 */
  readonly maxFramesPerMin: Readonly<Record<string, number>>;
  /** 每端每分钟最多收多少秒音频。 */
  readonly maxAudioSecPerMin: number;
  /** 每端每日最多上行多少字节。 */
  readonly maxBytesPerEndDay: number;
  /** 原始捕获保留小时数（`cleanup` 的判据）。 */
  readonly retentionHours: number;
  /** 一次 `look()` 允许的帧数区间（含端点）。 */
  readonly minFramesPerLook: number;
  readonly maxFramesPerLook: number;
  /** 单帧上限（像素长边 / 字节）。 */
  readonly maxFramePx: number;
  readonly maxFrameBytes: number;
}

/** 默认预算（方案 §10 S2 判据 7 的三个数字 + 两条帧上限）。 */
export const SENSE_DEFAULT_LIMITS: SenseLimits = {
  maxFramesPerMin: { glasses: 6, phone: 2 },
  maxAudioSecPerMin: 60,
  maxBytesPerEndDay: 200 * 1024 * 1024,
  retentionHours: 24,
  minFramesPerLook: 1,
  maxFramesPerLook: 3,
  maxFramePx: 1280,
  maxFrameBytes: 500 * 1024,
};

/**
 * 某形制每分钟帧预算：**查表命中就用表值，查不到就是 0**。
 *
 * 为什么缺省 0 而不是"给个宽松值"：没有写进预算表的形制（耳机/戒指/其它端）**没有视觉通道**
 *   （`TERMINAL_KIND_CHANNELS` 里它们没有 `sight`）；给非零预算等于默许一个没相机的端收帧。
 */
export function framesPerMinForKind(kind: string | null | undefined, limits: SenseLimits = SENSE_DEFAULT_LIMITS): number {
  const key = String(kind ?? '').trim();
  const n = limits.maxFramesPerMin[key];
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 审计留痕（生产写 `wa_external_calls`；回归喂数组）。**被拒也要留**——拒绝 ≠ 静默。 */
export interface SenseAuditEntry {
  terminalId: string;
  channel: SenseChannel;
  result: 'ok' | 'denied' | 'error';
  reason?: string;
  /** 落盘文件名（未落盘 ⇒ 不传）。 */
  file?: string;
  bytes?: number;
}

/** 落盘面（只到"写一个文件 / 列目录 / 删文件"三件；不引入 fs 类型，回归可用内存实现）。 */
export interface SenseFs {
  /** 递归建目录（幂等）。 */
  mkdir(dir: string): void;
  /** 写文件；调用方保证 `name` 是本模块**自己拼的**（不含用户输入）。 */
  writeFile(file: string, data: Uint8Array | string): void;
  /** 列目录（不存在 ⇒ 空数组）。 */
  list(dir: string): string[];
  /** 文件字节数与修改时刻（毫秒）；不存在 ⇒ `null`。 */
  stat(file: string): { size: number; mtimeMs: number } | null;
  /** 删文件（不存在不报错）。 */
  remove(file: string): void;
}

/** 门端点回包（与 `inbound-gate.InboundResult` **同形**）。 */
export interface SenseResult {
  status: number;
  body: unknown;
}

/** 上行载荷（门外 JSON；一律按 `unknown` 收，逐字段收窄）。 */
export interface SenseBody {
  channel?: unknown;
  /** 音频：时长（秒）/ 内容（base64 或纯文本转写）。 */
  seconds?: unknown;
  data?: unknown;
  mime?: unknown;
  /** 帧：像素长边（端自报；不报就按上限算）。 */
  px?: unknown;
  /** 帧/音频的稳定标识（端可给；不给就由本模块按序号生成——**不覆盖**旧文件）。 */
  request_id?: unknown;
}

/** `look()` 的入参（按需之眼：会话级 1–3 帧）。 */
export interface LookInput {
  seconds?: unknown;
  frames?: unknown;
}

export interface SenseIngestDeps {
  /** 原始捕获根（生产＝`path.join(dataDir,'sense')`）。 */
  root: string;
  fs: SenseFs;
  /** 审计（生产写 `wa_external_calls`）。 */
  audit(entry: SenseAuditEntry): void;
  /** 该端的形制（生产＝`terminalKindOf`）；查不到 ⇒ `other`（没有视觉预算）。 */
  kindOf(terminalId: string): string | null | undefined;
  limits?: Partial<SenseLimits>;
  /** 注入时刻（回归用；生产不传 ⇒ 真实时刻）。 */
  now?(): Date;
  /**
   * 转写链（S2-a：音频 → 文本）。**不装配 ⇒ 如实 503 `transcriber_unavailable`**，
   * 而不是收下音频却假装"已听懂"。
   */
  transcribe?(input: { bytes: number; mime?: string; data: string }): Promise<string | null> | string | null;
  /**
   * zx_20261201_3 C1：转写成功后的**下一跳**——把文本交给装配层判短意图并（可逆时）真建任务。
   * 未注入 ⇒ 行为与上一轮逐字一致（只回文本，不建任务）；本模块不自己建任务（端不推理、账只在一处）。
   */
  onUtterance?(input: {
    terminalId: string;
    capabilities: readonly string[];
    threadId: string | null;
    text: string;
    file: string;
  }): Promise<VoiceIntakeOutcome | null> | VoiceIntakeOutcome | null;
  /**
   * zx_20261201_3 C4-a：感知上行的**结论**写进 `thread_id` 的事实线（只写一句，不存原文/路径）。
   * 未注入 ⇒ 不写（旧装配/单测行为不变）。
   */
  onThreadEvent?(input: { terminalId: string; threadId: string | null; summary: string; attachmentCount: number }): void;
}

/** 端点端口——`inbound-gate` 消费的窄面（`PairingPort` 同范式）。 */
export interface SensePort {
  ingest(terminalId: string, capabilities: readonly string[], body: unknown): Promise<SenseResult> | SenseResult;
  look(terminalId: string, capabilities: readonly string[], body: unknown): Promise<SenseResult> | SenseResult;
  cleanup(now?: Date): { removed: number; kept: number };
}

/** 能力名：感知上行的**唯一许可键**（默认不授；见模块头 ①）。 */
export const SENSE_CAPABILITY = 'sense_uplink' as const;

/** 音频 mime → 盘上扩展名（采用进 attachments 后按扩展名判族；识别不出 ⇒ `bin`，不冒充 `.txt`）。 */
export function audioExtOf(mime: unknown): string {
  const m = String(mime ?? '').toLowerCase();
  if (/mpeg|mp3/.test(m)) return 'mp3';
  if (/wav|x-wav/.test(m)) return 'wav';
  if (/mp4|m4a/.test(m)) return 'm4a';
  if (/amr/.test(m)) return 'amr';
  if (/ogg/.test(m)) return 'ogg';
  if (/webm/.test(m)) return 'webm';
  if (/aac/.test(m)) return 'aac';
  if (/flac/.test(m)) return 'flac';
  return 'bin';
}

/** UTC 日期目录名（`2026-12-01`）——**UTC**，与 `data/sense/` 的保留判据同一时钟口径。 */
export function senseDayDir(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * 造一个感知上行端口。
 *
 * 计数在**进程内**按键滚动（`terminalId|channel`）——重启即清零是**如实的**：重启后没有在途预算，
 *   假装"还记得上一分钟收了几张"反而会拒掉合法请求。真正的长期约束是 `maxBytesPerEndDay`
 *   （按落盘文件的 mtime 数真实字节，重启不丢）。
 */
export function createSensePort(deps: SenseIngestDeps): SensePort {
  const limits: SenseLimits = { ...SENSE_DEFAULT_LIMITS, ...(deps.limits ?? {}) };
  const nowOf = (): Date => (deps.now ? deps.now() : new Date());
  /** 滚动一分钟窗口：`terminalId|channel` ⇒ 已用（帧数 或 音频秒数）。 */
  const used = new Map<string, { at: number; amount: number }>();

  const bucketOf = (key: string, atMs: number): { at: number; amount: number } => {
    const cur = used.get(key);
    if (!cur || atMs - cur.at >= 60_000) {
      const fresh = { at: atMs, amount: 0 };
      used.set(key, fresh);
      return fresh;
    }
    return cur;
  };

  const deny = (terminalId: string, channel: SenseChannel, reason: string, status = 403): SenseResult => {
    deps.audit({ terminalId, channel, result: 'denied', reason });
    return { status, body: { error: reason } };
  };

  /** 当日已用字节（数落盘文件真实大小；目录读不出来按 0 算，不因数不清就拒人）。 */
  const bytesToday = (terminalId: string, now: Date): number => {
    const dir = `${deps.root}/${senseDayDir(now)}`;
    let files: string[] = [];
    try { files = deps.fs.list(dir); } catch { files = []; }
    let sum = 0;
    for (const f of files) {
      if (!f.startsWith(`${terminalId}-`)) continue;
      try { sum += deps.fs.stat(`${dir}/${f}`)?.size ?? 0; } catch { /* 数不出来不计 */ }
    }
    return sum;
  };

  /**
   * 收一条上行件。
   *
   * 判据次序（**先问再动**，被拒一律留痕且不落盘）：
   *   ① 通道合法 → ② `sense_uplink` 已授 → ③ 该形制有这条通道 → ④ 滚动预算 → ⑤ 日字节预算 → ⑥ 落盘。
   */
  const ingest = async (terminalId: string, capabilities: readonly string[], body: unknown): Promise<SenseResult> => {
    const b = asRecord(body);
    const channel = b.channel;
    if (!isSenseChannel(channel)) return { status: 400, body: { error: 'unknown_channel', allowed: [...SENSE_CHANNELS] } };
    // ① 能力闸（默认不授；被拒也留痕）。
    if (!capabilities.includes(SENSE_CAPABILITY)) return deny(terminalId, channel, 'capability_not_granted');
    const kind = deps.kindOf(terminalId) ?? 'other';
    const now = nowOf();
    const atMs = now.getTime();

    if (channel === 'audio') {
      const seconds = Number(b.seconds);
      const sec = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
      if (sec <= 0) return deny(terminalId, channel, 'invalid_payload', 400);
      const bucket = bucketOf(`${terminalId}|audio`, atMs);
      if (bucket.amount + sec > limits.maxAudioSecPerMin) return deny(terminalId, channel, 'over_budget', 429);
      if (!deps.transcribe) {
        // 转写链没装配 ⇒ 如实说没有这项服务（收下音频却假装听懂是更坏的错）。
        return deny(terminalId, channel, 'transcriber_unavailable', 503);
      }
      const data = typeof b.data === 'string' ? b.data : '';
      if (!data) return deny(terminalId, channel, 'invalid_payload', 400);
      const mime = typeof b.mime === 'string' ? b.mime : undefined;
      // 声明是音频 ⇒ `data` 是 base64 字节：**解码后**落盘（否则“采用”出去的附件是一串 base64 文本、
      //   扩展名还是 .txt，播放器打不开——M-5）。没有 mime / 非音频 ⇒ 端给的是已转写文本，照旧落 .txt。
      const isAudio = typeof mime === 'string' && /^audio\//i.test(mime);
      const payload: Uint8Array | string = isAudio ? Buffer.from(data, 'base64') : data;
      const bytes = Buffer.isBuffer(payload) ? payload.length : Buffer.byteLength(payload, 'utf8');
      if (bytesToday(terminalId, now) + bytes > limits.maxBytesPerEndDay) {
        return deny(terminalId, channel, 'over_budget', 429);
      }
      bucket.amount += sec;
      const file = `${terminalId}-${atMs}-audio.${isAudio ? audioExtOf(mime) : 'txt'}`;
      const dir = `${deps.root}/${senseDayDir(now)}`;
      try { deps.fs.mkdir(dir); } catch { /* 目录已存在 */ }
      deps.fs.writeFile(`${dir}/${file}`, payload);
      let text: string | null = null;
      try {
        text = await deps.transcribe({ bytes, ...(mime ? { mime } : {}), data });
      } catch {
        text = null;
      }
      if (text === null) {
        // zx_20261201_1 S3 判据 5：转写失败如实 `transcribe_failed`（不假装"语音没内容"）。
        deps.audit({ terminalId, channel, result: 'error', reason: 'transcribe_failed', file, bytes });
        return { status: 502, body: { error: 'transcribe_failed', file } };
      }
      deps.audit({ terminalId, channel, result: 'ok', file, bytes });
      // zx_20261201_3 C1：转写后的下一跳（判短意图 + 可逆时真建任务）。失败不影响“已收下语音”这件事——
      //   受理结果如实放在 `intake` 里；未注入 ⇒ 不出现该字段（与上一轮响应逐字兼容）。
      const threadId = typeof b.thread_id === 'string' && b.thread_id.trim() ? b.thread_id.trim() : null;
      try {
        deps.onThreadEvent?.({ terminalId, threadId, summary: text, attachmentCount: 1 });
      } catch { /* 事实线写失败不影响已收下的语音 */ }
      let intake: VoiceIntakeOutcome | null = null;
      if (deps.onUtterance) {
        try {
          intake = await deps.onUtterance({ terminalId, capabilities, threadId, text, file });
        } catch {
          intake = null;
        }
      }
      // 协议面一律 snake_case（与门内其它端点同形）；内部类型用 camelCase。
      const wire = intake ? {
        ...(intake.taskId ? { task_id: intake.taskId } : {}),
        ...(intake.approvalRequired ? { approval_required: true } : {}),
        ...(intake.planId ? { plan_id: intake.planId } : {}),
        ...(intake.approvalCode ? { approval_code: intake.approvalCode } : {}),
        ...(intake.reason ? { reason: intake.reason } : {}),
        ...(intake.dispatchedTo ? { dispatched_to: intake.dispatchedTo } : {}),
      } : null;
      return { status: 200, body: { channel, file, bytes, text, ...(wire ? { intake: wire } : {}) } };
    }

    // ── frame：按需抓帧（1–3 张，每帧 ≤1280px / ≤500KB）────────────────────────────
    const frameBudget = framesPerMinForKind(kind, limits);
    if (frameBudget <= 0) return deny(terminalId, channel, 'channel_not_available');
    const frames = Math.floor(Number(b.frames) > 0 ? Number(b.frames) : 1);
    if (frames < 1 || frames > limits.maxFramesPerLook) return deny(terminalId, channel, 'too_many_frames', 400);
    const px = Math.floor(Number(b.px) > 0 ? Number(b.px) : limits.maxFramePx);
    if (px > limits.maxFramePx) return deny(terminalId, channel, 'frame_too_large', 413);
    const data = typeof b.data === 'string' ? b.data : '';
    const bytes = Buffer.byteLength(data, 'utf8');
    if (bytes > limits.maxFrameBytes) return deny(terminalId, channel, 'frame_too_large', 413);
    const bucket = bucketOf(`${terminalId}|frame`, atMs);
    if (bucket.amount + frames > frameBudget) return deny(terminalId, channel, 'over_budget', 429);
    if (bytesToday(terminalId, now) + bytes > limits.maxBytesPerEndDay) {
      return deny(terminalId, channel, 'over_budget', 429);
    }
    if (!data) return deny(terminalId, channel, 'invalid_payload', 400);
    bucket.amount += frames;
    const dir = `${deps.root}/${senseDayDir(now)}`;
    try { deps.fs.mkdir(dir); } catch { /* 目录已存在 */ }
    // 命名用**时刻 + 序号**：同毫秒多帧也不覆盖（方案判据 4「命名不覆盖」）。
    const files: string[] = [];
    for (let i = 0; i < frames; i++) {
      let name = `${terminalId}-${atMs}-${i}.frame`;
      let n = 0;
      while (deps.fs.stat(`${dir}/${name}`)) name = `${terminalId}-${atMs}-${i}-${++n}.frame`;
      deps.fs.writeFile(`${dir}/${name}`, i === 0 ? data : '');
      files.push(name);
    }
    deps.audit({ terminalId, channel, result: 'ok', file: files[0], bytes });
    try {
      const threadId = typeof b.thread_id === 'string' && b.thread_id.trim() ? b.thread_id.trim() : null;
      deps.onThreadEvent?.({ terminalId, threadId, summary: `收到 ${frames} 帧画面`, attachmentCount: frames });
    } catch { /* 事实线写失败不影响已收下的帧 */ }
    return { status: 200, body: { channel, files, frames, bytes } };
  };

  /**
   * 按需之眼：会话级 `1–3` 帧。
   * **不做**"打开摄像头录 30 秒"——`seconds` 在这里只是**预算占位**（每帧折 1 秒），
   *   `look({seconds:30})` 也只落 `maxFramesPerLook` 张：端那边抓多少由端决定，本机只保证**收的件数**在界内。
   */
  const look = async (terminalId: string, capabilities: readonly string[], body: unknown): Promise<SenseResult> => {
    const b = asRecord(body) as LookInput;
    const frames = Math.floor(Number(b.frames) > 0 ? Number(b.frames) : limits.maxFramesPerLook);
    const capped = Math.min(Math.max(frames, limits.minFramesPerLook), limits.maxFramesPerLook);
    return ingest(terminalId, capabilities, { channel: 'frame', frames: capped, data: 'requested' });
  };

  /**
   * 保留期清理：删 `retentionHours` 之前的原始捕获。
   * ⚠ **只扫自己的根**（`data/sense/`）；`data/attachments/` 不在本模块视野内，也就不会被误删。
   */
  const cleanup = (at?: Date): { removed: number; kept: number } => {
    const now = at ?? nowOf();
    const cutoff = now.getTime() - limits.retentionHours * 3_600_000;
    let removed = 0;
    let kept = 0;
    let days: string[] = [];
    try { days = deps.fs.list(deps.root); } catch { days = []; }
    for (const day of days) {
      const dir = `${deps.root}/${day}`;
      let files: string[] = [];
      try { files = deps.fs.list(dir); } catch { files = []; }
      for (const f of files) {
        const st = (() => { try { return deps.fs.stat(`${dir}/${f}`); } catch { return null; } })();
        if (!st) continue;
        if (st.mtimeMs < cutoff) { deps.fs.remove(`${dir}/${f}`); removed++; } else kept++;
      }
    }
    return { removed, kept };
  };

  return { ingest, look, cleanup };
}

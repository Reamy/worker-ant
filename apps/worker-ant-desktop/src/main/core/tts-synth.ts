/**
 * zx_20261201_1 S3 生产接线（F5 口播回执）——**系统 TTS 合成器**。
 *
 * §18.9 未接线项 #6 的收口：`tts-out.ts` 的 `speak()` 此前只有 rr 的假合成器，
 *   生产装配没有 `synth` ⇒ 口播恒回落文本。本模块给一个**真能出声**的窄实现：
 *   走 macOS 自带的 `say`（方案 §S3：系统 TTS / 模型 TTS 二选一，本机无 TTS 模型）。
 *
 * 三条纪律：
 *   ① **如实**：非 darwin / 没有 `say` / 非 0 退出 / 超时 ⇒ 一律返回 `false`，
 *      由 `tts-out.speak` 如实转 `tts_unavailable` 并回落同一份文本——绝不谎称已播报。
 *   ② **有界**：合成器可能卡住（长文本/音频设备忙）；超时先 SIGTERM 再判失败，不无限等。
 *   ③ **零 electron / 零网络**：只 spawn 一个本地可执行；`spawn`/平台/超时全可注入，rr 直跑真实现。
 */

import { spawn } from 'node:child_process';
import type { SpeechSynth } from './tts-out.js';

/** 单句口播的合成超时（默认 30s；与 `tts-out` 的时长上限同量级）。 */
export const TTS_SAY_TIMEOUT_MS = 30_000;

/** 只用到的那一小面（令 rr 可用假子进程直测超时/失败分支）。 */
export interface SynthChild {
  on(event: 'error', cb: (err: Error) => void): void;
  on(event: 'close', cb: (code: number | null) => void): void;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface SynthSpawn {
  (bin: string, args: string[], opts: { stdio: 'ignore' }): SynthChild;
}

export interface SystemSynthDeps {
  /** 平台（默认 `process.platform`；rr 注入）。 */
  platform?: NodeJS.Platform;
  /** spawn 实现（默认 `node:child_process.spawn`；rr 注入假件）。 */
  spawnImpl?: SynthSpawn;
  timeoutMs?: number;
}

/**
 * 造一个系统 TTS 合成器（macOS `say`）。
 *
 * 返回的 `SpeechSynth` 只回答一件事：**这次真的出声了吗**。它不判断文本长度
 *   （截断在 `tts-out.planSpeech`，一处做）；也不 catch 调用方的错。
 */
export function createSystemSynth(deps: SystemSynthDeps = {}): SpeechSynth {
  const platform = deps.platform ?? process.platform;
  const spawnImpl: SynthSpawn = deps.spawnImpl ?? (spawn as unknown as SynthSpawn);
  const timeoutMs = deps.timeoutMs ?? TTS_SAY_TIMEOUT_MS;

  return (text: string) => new Promise<boolean>((resolve) => {
    const clean = String(text ?? '').trim();
    // 非 macOS 或空文本：没有可用的系统 TTS ⇒ 如实 false（不假装念过）。
    if (!clean || platform !== 'darwin') {
      resolve(false);
      return;
    }
    let child: SynthChild;
    try {
      child = spawnImpl('say', [clean], { stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
      finish(false);
    }, timeoutMs);
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

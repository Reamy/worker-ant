/**
 * zx_20261204_8 S6「简·留」：原文取回口（`context:retrieve`）+ 容量口径口（`context:payloadUsage`）。
 *
 * 方案出处：`plans/improve/zx_20261204_8.md` §2.3「取回」行——
 *   新 IPC `context:retrieve({handle})` → `{text, sha256, evicted: boolean}`；单测断言取回内容 sha256 与原文相等。
 *
 * 设计口径：
 *   · 本口**只读**（除刷新 `last_read_at` 的 LRU 记账外不写库），不挂档位闸——句柄是本机的东西，
 *     锁档时用户仍应能核对"它省略了什么"；
 *   · 取回失败**如实给原因**（未找到 / 已驱逐 / 校验不符 / 存储不可用），**不抛**、不给"半份原文"；
 *   · 句柄可带 `ctx:` 前缀（账单卡里就长这样），归一化在 core 层做（`normalizeContextPayloadHandle`），本口不重复判据。
 */
import { ipcMain } from 'electron';
import type Database from 'better-sqlite3';
import {
  clearContextPayloadBodies,
  contextPayloadUsage,
  retrieveContextPayload,
  type ContextPayloadDb,
} from '../core/context-payloads.js';

export function initContextPayloadsIpc(db: Database.Database): void {
  const pdb = db as unknown as ContextPayloadDb;

  // 取回：入参既接受 `'p-xxxx'` / `'ctx:p-xxxx'` 字符串，也接受 `{ handle }`（方案 §2.3 写的是对象形态）。
  ipcMain.handle('context:retrieve', async (_event, arg: unknown) => retrieveContextPayload(pdb, arg));

  // 容量与用量：设置页「上限 / 已用」与 S7 省账可见的数据源（只读）。
  ipcMain.handle('context:payloadUsage', async () => contextPayloadUsage(pdb));

  // zx_20261204_11 D「清」：用户显式清空已存正文（句柄行保留、置 evicted；不可撤销）。
  //   只此一个写口；返回清掉的行数，界面据此刷新容量并如实回执。
  ipcMain.handle('context:payloadClear', async () => ({ cleared: clearContextPayloadBodies(pdb) }));
}

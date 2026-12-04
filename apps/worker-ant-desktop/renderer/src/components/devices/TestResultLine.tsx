/**
 * zx_20261204_3 S5「器」：测试连接结果的**共用呈现**——设备页 MQTT/HA/云账号三处同一句，
 * 不在各块各写一份（承「词表第二落点」纪律）。
 */
import type { DeviceTestResult } from '../../../../src/main/core/device-diagnostics.js';

export function TestResultLine({ r }: { r: DeviceTestResult | null }) {
  if (!r) return null;
  return (
    <div className={`mt-1.5 text-mini ${r.ok ? 'text-ok' : 'text-warn'}`}>
      {r.ok ? '连接成功' : '连接失败'} · {r.protocol.toUpperCase()} · <span className="font-mono text-ink-soft">{r.endpoint}</span>
      {r.latencyMs > 0 && <span className="text-ink-mute"> · {r.latencyMs}ms</span>}
      {r.discoveryTopics != null && <span className="text-ink-mute"> · 测试窗口收到 {r.discoveryTopics} 条保留消息</span>}
      {r.deviceCount != null && <span className="text-ink-mute"> · 账号下 {r.deviceCount} 台设备</span>}
      {r.statusCode != null && <span className="text-ink-mute"> · HTTP {r.statusCode}</span>}
      <div className="text-ink-mute">{r.detail}</div>
    </div>
  );
}

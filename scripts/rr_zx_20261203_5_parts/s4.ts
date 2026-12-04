import type { RrHarness } from '../rr_zx_20261203_5.js';
import { scanForSecrets } from '../../apps/worker-ant-desktop/src/main/core/secret-scan.js';

/** S4「密」：密钥扫描不再把方案文件名当口令。 */
export function runS4(h: RrHarness): void {
  console.log('\n=== S4 密：密钥扫描误报 ===');

  const countKind = (text: string, kind: 'password_arg' | 'password_key'): number =>
    scanForSecrets(text).filter((x) => x.kind === kind).length;

  // 反证：方案文件名不再被当成口令参数（旧正则会把 -plan-2.md 报成 password_arg）。
  h.eq(
    countKind('plans/finance-optimization-plan-2.md', 'password_arg'),
    0,
    '方案文件名不产生 password_arg',
  );

  // 常见同前缀选项与普通文件名也不应命中。
  for (const spec of ['-partition2', '-plan-only-word', '-profile2', 'README.md']) {
    h.eq(countKind(spec, 'password_arg'), 0, `${spec} 不产生 password_arg`);
  }

  // 真实口令参数仍命中（保留 8+ 字符且含数字/@+ 的强度）。
  for (const spec of ['mysql -pAbc12345', '-p@secret123', '-p12345678']) {
    h.eq(countKind(spec, 'password_arg'), 1, `${spec} 产生 1 条 password_arg`);
  }

  // 键值口令规则不受影响（PASSWORD_KEY_RE 要求值带引号）。
  h.eq(
    countKind('--password="secret123"', 'password_key'),
    1,
    '键值口令仍产生 1 条 password_key',
  );

  // 同一段文本里文件名与真实口令并存：只报真实口令那一条，不是两条。
  h.eq(
    countKind('plans/finance-optimization-plan-2.md 与 mysql -pAbc12345', 'password_arg'),
    1,
    '文件名与真实口令并存只报 1 条',
  );
}

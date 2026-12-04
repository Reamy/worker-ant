/**
 * rr_zx_20261202_4_s7 —— 里程碑 S7「设备云 SPI 与终端设备目录」的受控回归。
 *
 * 触发来源：`plans/improve/zx_20261202_1.md` §4.4（设备云 SPI 设计 + 四条纪律 + 首批 2 家 + AI 终端 device_list）、
 *   §5 S7 段（交付 / 验收 / 不做）、§10 Q2 裁定（首批 = 小米 miot + 美的；涂鸦复用为第 3 实现）。
 *   细化规划见 `plans/improve/zx_20261202_1/S7_细化规划.md`，实测回填见 `S7_回填.md`。
 *
 * 纪律（承 `rr_zx_20261202_3.ts` 的写法）：
 *   · **能 import 真值就不猜文本**：两个 Provider、纯函数、脱敏投影、能力白名单全部直引生产实现；
 *   · **零真实网络**：两家 Provider 一律注入假传输（`transport`），断言只看假传输收到的请求；
 *   · **不加失败字形**（`✗`）：`pnpm rr:all` 汇总器按字形计数；
 *   · **不传 `distDir` 调 `checkBuildPins`**：本套件只管源码侧钉子（P1–P5），不要求先 tsup。
 *
 * 组与方案验收的对应：
 *   D1 注册与接线（验收①）· D2 列表映射 · D3 命令映射与"翻不出即拒"（验收④半）·
 *   D4 未适配明确错误码（验收②）· D5 SPI 没为厂商开洞（验收①）·
 *   D6 脱敏 4 键（验收③）· D7 默认不授（验收③）· D8 接线（验收③）
 *
 * 诚实口径：方案验收④「控制动作四关（权限/状态/联动/审计）各有 1 条用例」由**既有 device 套件**覆盖；
 *   本套件只证 Provider 侧的"翻不出即拒"，**不**在这里重复造四关用例（不把未做的事记成做过了）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import {
  controlCloudDevice,
  getDeviceProvider,
  listDeviceProviders,
  registerDeviceProvider,
  unregisterDeviceProvider,
} from '../apps/worker-ant-desktop/src/main/core/device-provider.js';
import {
  MIDEA_API_HOSTS,
  buildMideaCommand,
  createMideaProvider,
  resolveMideaBaseUrl,
  type MideaRequest,
  type MideaResponse,
} from '../apps/worker-ant-desktop/src/main/core/providers/midea-cloud.js';
import {
  MIOT_API_HOSTS,
  buildMiotCommand,
  createMiotProvider,
  resolveMiotBaseUrl,
  type MiotRequest,
  type MiotResponse,
} from '../apps/worker-ant-desktop/src/main/core/providers/xiaomi-miot.js';
import {
  E_PROVIDER_UNSUPPORTED,
  PROVIDER_CATALOG,
  SUPPORTED_PROVIDER_IDS,
  isKnownProvider,
  unsupportedProviderResult,
} from '../apps/worker-ant-desktop/src/main/core/providers/provider-catalog.js';
import { TERMINAL_DEVICE_FIELDS, toTerminalDeviceCard } from '../apps/worker-ant-desktop/src/main/core/device-list-view.js';
import { DEFAULT_TERMINAL_CAPABILITIES, EXTERNAL_CAPABILITIES } from '../apps/worker-ant-desktop/src/main/core/external-calls.js';
import type { AnsDevice } from '../apps/worker-ant-desktop/src/main/core/device-registry.js';

let pass = 0;
let fail = 0;
function ok(cond: boolean, label: string, detail?: string): void {
  if (cond) { pass++; console.log(`  ok ${label}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`); }
}
function eq(actual: unknown, expect: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expect);
  ok(a === e, label, `${a} vs ${e}`);
}

const root = path.join(__dirname, '..');
const A = 'apps/worker-ant-desktop';
const PROVIDERS_DIR = path.join(root, A, 'src/main/core/providers');

// ── 厂商报文标本（**离线**：字段名按公开通识形态写，真账号联调才需替换，见细化规划 §3） ──

/** 美的云设备列表：2 台（一台空调、一盏灯）。 */
const MIDEA_LIST_BODY = JSON.stringify({
  code: 0,
  message: 'ok',
  data: {
    list: [
      { applianceId: 'dev1', name: '客厅空调', applianceType: 'ac', capabilities: ['power', 'temperature'] },
      { applianceId: 'dev2', name: '卧室灯', applianceType: 'light', capabilities: ['power'] },
    ],
    hasMore: false,
  },
});

/** miot 设备列表：2 台。 */
const MIOT_LIST_BODY = JSON.stringify({
  code: 0,
  message: 'ok',
  result: {
    list: [
      { did: '1001', name: '卧室灯', model: 'yeelink.light.color1' },
      { did: '1002', name: '净化器', model: 'zhimi.airpurifier.m1' },
    ],
  },
});

const mideaRequests: MideaRequest[] = [];
const miotRequests: MiotRequest[] = [];

/** 假美的传输：按 URL 分流；**不触网**。 */
async function fakeMideaTransport(req: MideaRequest): Promise<MideaResponse> {
  mideaRequests.push(req);
  if (req.url.includes('/v1/device/list')) return { status: 200, body: MIDEA_LIST_BODY };
  if (req.url.includes('/v1/device/control')) return { status: 200, body: '{"code":0,"message":"ok","data":{}}' };
  if (req.url.includes('/v1/device/state')) {
    return { status: 200, body: '{"code":0,"data":{"attributes":{"power":"on"},"online":true}}' };
  }
  return { status: 404, body: '{"code":404,"message":"not found"}' };
}

/** 假 miot 传输：按路径分流；**不触网**。 */
async function fakeMiotTransport(req: MiotRequest): Promise<MiotResponse> {
  miotRequests.push(req);
  if (req.url.includes('/app/home/device_list')) return { status: 200, body: MIOT_LIST_BODY };
  if (req.url.includes('/app/home/rpc/')) return { status: 200, body: '{"code":0,"message":"ok","result":{}}' };
  return { status: 404, body: '{"code":404,"message":"not found"}' };
}

/** 一条**带敏感字段**的台账设备（D6 用它证明脱敏真的把敏感字段剔掉了）。 */
function sensitiveDevice(over: Partial<AnsDevice> = {}): AnsDevice {
  return {
    id: 'internal-id-1',
    name: '客厅空调',
    alias: '客厅空调',
    room: ' 客厅 ',
    kind: 'ac',
    kind_class: 'ac',
    protocol: 'cloud',
    address: 'midea:dev1',
    port: 54321,
    capabilities: ['power'],
    controllable: true,
    authorized: true,
    status: { secretRef: 'sec-ref-1', ip: '192.168.1.9' },
    desired: null,
    online: null,
    first_seen: '2026-12-02 00:00:00',
    last_seen: '2026-12-02 00:00:00',
    ...over,
  };
}

// ==================== D1 注册与接线 ====================

async function groupD1(): Promise<void> {
  const midea = createMideaProvider({ transport: fakeMideaTransport, tokenProvider: () => 'token-abc' });
  const miot = createMiotProvider({
    transport: fakeMiotTransport,
    tokenProvider: () => ({ serviceToken: 'service-token', ssecurity: 'ssecurity' }),
  });

  eq(midea.id, 'midea', 'D1-1 美的 Provider id = midea');
  eq(midea.label, '美的', 'D1-2 美的 Provider label 是中文人话');
  eq(miot.id, 'miot', 'D1-3 miot Provider id = miot');

  registerDeviceProvider(midea);
  registerDeviceProvider(miot);
  ok(getDeviceProvider('midea') === midea, 'D1-4 registerDeviceProvider 后 getDeviceProvider(midea) 命中同一实例');
  ok(getDeviceProvider('miot') === miot, 'D1-5 registerDeviceProvider 后 getDeviceProvider(miot) 命中同一实例');
  const ids = listDeviceProviders().map((p) => p.id);
  ok(ids.includes('midea') && ids.includes('miot'), 'D1-6 listDeviceProviders 含两家（仪表盘可列）', ids.join(','));

  // 接线：既有 `controlCloudDevice` 按地址前缀 `<providerId>:<deviceId>` 选路——证明"新增一家只改 provider 一处"。
  const routed = await controlCloudDevice(sensitiveDevice(), 'turn_on', {});
  ok(routed.ok, 'D1-7 云端传动经注册表真实路由到 midea（未改 device-provider.ts）', routed.result);
  ok(mideaRequests.length > 0 && mideaRequests[mideaRequests.length - 1]!.url.includes('/v1/device/control'),
    'D1-8 路由后假传输收到了控制请求');
}

// ==================== D2 列表映射 ====================

async function groupD2(): Promise<void> {
  const midea = createMideaProvider({ transport: fakeMideaTransport, tokenProvider: () => 'token-abc' });
  const list = await midea.listDevices();
  eq(list.length, 2, 'D2-1 假报文 2 台 ⇒ listDevices 返回 2 条');
  eq(list.map((d) => d.id), ['dev1', 'dev2'], 'D2-2 设备 id 取自厂商 applianceId（原样）');
  eq(list.map((d) => d.name), ['客厅空调', '卧室灯'], 'D2-3 设备名原样透传');
  eq(list[0]!.kind, 'ac', 'D2-4 类目取自厂商自述 applianceType（不猜）');
  ok(list[0]!.capabilities?.includes('power') === true, 'D2-5 能力取自设备自述');
  ok(list[0]!.controllable === true, 'D2-6 有自述能力 ⇒ 可标记为可控（能控 ≠ 许控，授权仍在台账）');

  const miotList = await createMiotProvider({
    transport: fakeMiotTransport,
    tokenProvider: () => ({ serviceToken: 'st', ssecurity: 'sc' }),
  }).listDevices();
  eq(miotList.map((d) => d.id), ['1001', '1002'], 'D2-7 miot 设备 id 取自 did');
  eq(miotList.length, 2, 'D2-8 miot 假报文 2 台 ⇒ 返回 2 条');
}

// ==================== D3 命令映射与"翻不出即拒" ====================

async function groupD3(): Promise<void> {
  const midea = createMideaProvider({ transport: fakeMideaTransport, tokenProvider: () => 'token-abc' });
  await midea.listDevices();

  const before = mideaRequests.length;
  const r1 = await midea.control('dev1', 'turn_on', {});
  ok(r1.ok, 'D3-1 turn_on 经假传输被受理', r1.result);
  eq(mideaRequests.length, before + 1, 'D3-2 恰好发出 1 次控制请求');

  const sent = mideaRequests[mideaRequests.length - 1]!;
  const expected = buildMideaCommand({ baseUrl: MIDEA_API_HOSTS.cn, accessToken: 'token-abc', deviceId: 'dev1', action: 'turn_on', args: {} });
  if (expected.ok) {
    eq(sent.url, expected.request.url, 'D3-3 请求地址 = 纯函数 buildMideaCommand 的期望');
    eq(sent.method, expected.request.method, 'D3-4 请求方法一致（POST）');
    eq(sent.body, expected.request.body, 'D3-5 请求体逐字一致');
  } else {
    ok(false, 'D3-3 buildMideaCommand(turn_on) 应给出请求', expected.error);
  }
  ok(typeof sent.body === 'string' && sent.body.includes('"name":"power"') && sent.body.includes('"value":"on"'),
    'D3-6 体里是 power=on 数据点（不是随便一个字段）', sent.body ?? '');

  // 翻不出动作 ⇒ 明确拒，且**不发任何请求**（不猜、不误发）。
  const beforeBad = mideaRequests.length;
  const r2 = await midea.control('dev1', 'dance', {});
  ok(!r2.ok && r2.result.includes('不支持'), 'D3-7 翻不出动作 ⇒ {ok:false} 且文案含「不支持」', r2.result);
  eq(mideaRequests.length, beforeBad, 'D3-8 被拒的动作零出站请求（不猜数据点）');

  // miot：不内置数据点表——不给 siid/piid 就拒；给了才构造 RPC。
  const auth = { serviceToken: 'st', ssecurity: 'sc' };
  const bad = buildMiotCommand({ baseUrl: MIOT_API_HOSTS.cn, auth, deviceId: '1001', action: 'turn_on', args: {}, nonce: 'n1' });
  ok(!bad.ok && bad.error.includes('不支持'), 'D3-9 miot 缺 siid/piid ⇒ 明确拒（不内置数据点表）', bad.ok ? '' : bad.error);
  const good = buildMiotCommand({ baseUrl: MIOT_API_HOSTS.cn, auth, deviceId: '1001', action: 'turn_on', args: { siid: 2, piid: 1 }, nonce: 'n1' });
  ok(good.ok && good.request.url.endsWith('/app/home/rpc/1001'), 'D3-10 miot 显式 siid/piid ⇒ 构造 RPC 请求',
    good.ok ? good.request.url : good.error);

  // getState：美的有、miot 无（无 siid 清单就编不出状态 ⇒ 如实 unsupported，不伪造）。
  const st = await midea.getState?.('dev1');
  ok(st != null && st.ok === true && st.online === true, 'D3-11 美的 getState 透传平台明确在线态',
    st == null ? '(getState 缺失)' : JSON.stringify(st));
  ok(!createMiotProvider({ transport: fakeMiotTransport, tokenProvider: () => ({ serviceToken: 'st', ssecurity: 'sc' }) }).getState,
    'D3-12 miot 未实现 getState（交由 SPI 如实回 unsupported，不伪造状态）');
}

// ==================== D4 未适配厂商：明确错误码 ====================

function groupD4(): void {
  const haier = unsupportedProviderResult('haier');
  eq(haier.ok, false, 'D4-1 unsupportedProviderResult 恒 ok:false');
  eq(haier.code, E_PROVIDER_UNSUPPORTED, 'D4-2 错误码 = E_PROVIDER_UNSUPPORTED');
  ok(haier.result.includes('可申请适配'), 'D4-3 文案含「可申请适配」（不静默失败）', haier.result);
  ok(haier.result.includes('未发出任何网络请求'), 'D4-4 文案明说未联网（不超时的证据）');

  eq(isKnownProvider('haier'), false, 'D4-5 未适配登记 ≠ 已知（isKnownProvider(haier)=false）');
  eq(isKnownProvider('midea'), true, 'D4-6 已适配的 isKnownProvider(midea)=true');
  eq(isKnownProvider('miot'), true, 'D4-7 已适配的 isKnownProvider(miot)=true');

  const haierEntry = PROVIDER_CATALOG.find((e) => e.id === 'haier');
  eq(haierEntry?.status, 'unsupported', 'D4-8 登记表里 haier 的 status = unsupported');
  for (const id of SUPPORTED_PROVIDER_IDS) {
    eq(PROVIDER_CATALOG.find((e) => e.id === id)?.status, 'supported', `D4-9 已适配目录项 ${id} 的 status = supported`);
  }
  eq(unsupportedProviderResult('acme-cloud').code, E_PROVIDER_UNSUPPORTED, 'D4-10 目录里都没有的厂商同样给明确码（不是静默/超时）');
}

// ==================== D5 新增一家厂商只改 provider 一处 ====================

function groupD5(): void {
  const spiSrc = fs.readFileSync(path.join(root, A, 'src/main/core/device-provider.ts'), 'utf-8');
  ok(!spiSrc.includes('midea') && !spiSrc.includes('miot'),
    'D5-1 SPI 源码不含任何厂商字面量（没为厂商开洞）');
  ok(spiSrc.includes('interface DeviceProvider') && spiSrc.includes('registerDeviceProvider'),
    'D5-2 SPI 与注册表仍在原处（本轮没重造）');

  const files = fs.readdirSync(PROVIDERS_DIR).filter((f) => f.endsWith('-cloud.ts') || f === 'xiaomi-miot.ts');
  ok(files.length >= 3, 'D5-3 providers/ 下至少有 3 个云适配文件（tuya/midea/miot）', files.join(','));
  for (const f of files) {
    const src = fs.readFileSync(path.join(PROVIDERS_DIR, f), 'utf-8');
    ok(src.includes('DeviceProvider') && src.includes('label:') && src.includes('listDevices'),
      `D5-4 ${f} 自行实现 DeviceProvider（含 label / listDevices）`);
  }
  // 纪律 1 / 2：固定域名白名单在、且不读设置（凭据只经 secret_ref 注入）。
  eq(resolveMideaBaseUrl(), MIDEA_API_HOSTS.cn, 'D5-5 缺省 baseUrl ⇒ 官方固定域名（不接受运行时任意 URL）');
  let threw = '';
  try { resolveMideaBaseUrl('http://127.0.0.1:8080'); } catch (e) { threw = (e as Error).message; }
  ok(threw.includes('官方固定域名'), 'D5-6 非官方 baseUrl ⇒ 构造期当场抛（不静默回退）', threw);
  let threwMiot = '';
  try { resolveMiotBaseUrl('https://api.io.mi.com.evil'); } catch (e) { threwMiot = (e as Error).message; }
  ok(threwMiot.includes('官方固定域名'), 'D5-7 miot 同样只认官方固定域名', threwMiot);

  const mideaSrc = fs.readFileSync(path.join(PROVIDERS_DIR, 'midea-cloud.ts'), 'utf-8');
  const miotSrc = fs.readFileSync(path.join(PROVIDERS_DIR, 'xiaomi-miot.ts'), 'utf-8');
  // 只判 **import 行**（注释里说明"不碰 safeStorage"是文档，不是依赖——不能反过来把文档判成违规）。
  const importsOf = (src: string): string => src.split('\n').filter((l) => l.trimStart().startsWith('import')).join('\n');
  ok(!/settings/.test(importsOf(mideaSrc)) && !/safeStorage/.test(importsOf(mideaSrc)),
    'D5-8 美的适配不 import 设置/密钥库模块（凭据只经 secret_ref 注入）');
  ok(!/settings/.test(importsOf(miotSrc)) && !/safeStorage/.test(importsOf(miotSrc)),
    'D5-9 miot 适配不 import 设置/密钥库模块（凭据只经 secret_ref 注入）');
  ok(miotSrc.includes('时间敏感·需验证'), 'D5-10 miot 文件头如实标注协议细节需验证');
}

// ==================== D6 脱敏：4 键恰等于 TERMINAL_DEVICE_FIELDS ====================

function groupD6(): void {
  eq([...TERMINAL_DEVICE_FIELDS], ['name', 'room', 'kind', 'online'], 'D6-1 脱敏字段真源恰为 4 项');

  const card = toTerminalDeviceCard(sensitiveDevice());
  eq(Object.keys(card).sort(), [...TERMINAL_DEVICE_FIELDS].sort(), 'D6-2 输出键集合恰等于 4 项（多一个键就是泄露）');
  const json = JSON.stringify(card);
  ok(!json.includes('address'), 'D6-3 载荷不含 address', json);
  ok(!json.includes('port') && !json.includes('54321'), 'D6-4 载荷不含 port');
  ok(!json.includes('192.168'), 'D6-5 载荷不含内网 IP 字面量');
  ok(!json.toLowerCase().includes('secret'), 'D6-6 载荷不含 secret / secretRef');
  ok(!json.includes('midea:dev1'), 'D6-7 载荷不含云地址前缀（provider:deviceId）');

  eq(card.name, '客厅空调', 'D6-8 设备名取 alias || name');
  eq(card.room, '客厅', 'D6-9 房间归一空白后透传');
  eq(card.kind, 'ac', 'D6-10 类目原样');
  eq(card.online, null, 'D6-11 在线态未知 ⇒ null（不编成离线）');
  eq(toTerminalDeviceCard(sensitiveDevice({ online: false })).online, false, 'D6-12 明确离线 ⇒ false');
  eq(toTerminalDeviceCard(sensitiveDevice({ online: true })).online, true, 'D6-13 明确在线 ⇒ true');
  // 别名空串时回落设备自称（"按名使唤"同一口径）。
  eq(toTerminalDeviceCard(sensitiveDevice({ alias: '' })).name, '客厅空调', 'D6-14 无别名 ⇒ 回落设备自称');
}

// ==================== D7 默认不授（既有不变量） ====================

function groupD7(): void {
  ok((EXTERNAL_CAPABILITIES as readonly string[]).includes('device_list'), 'D7-1 能力白名单含 device_list');
  eq((DEFAULT_TERMINAL_CAPABILITIES as readonly string[]).includes('device_list'), false,
    'D7-2 默认授予面**不含** device_list（默认不授）');
  eq([...DEFAULT_TERMINAL_CAPABILITIES], ['intent_control'], 'D7-3 默认授予面仍是且仅是 intent_control（既有不变量未动）');
}

// ==================== D8 接线（不是只有纯函数） ====================

function groupD8(): void {
  const src = fs.readFileSync(path.join(root, A, 'src/main/core/external-calls.ts'), 'utf-8');
  ok(src.includes("'device_list'"), 'D8-1 invoke 主流程源码含 device_list 分支');
  ok(src.includes('toTerminalDeviceCard('), 'D8-2 分支体调用唯一脱敏投影 toTerminalDeviceCard(');
  ok(src.includes("capability_not_granted"), 'D8-3 未授权仍走既有 403 留痕路径（复用，不另写拒绝逻辑）');
  const ungrantedAt = src.indexOf('capability_not_granted');
  const branchAt = src.indexOf("if (capability === 'device_list')");
  ok(ungrantedAt > 0 && branchAt > ungrantedAt,
    'D8-4 分支位于「未授权 403」之后（先闸后读，次序没颠倒）', `ungranted@${ungrantedAt} branch@${branchAt}`);
}

// ==================== 主流程 ====================

async function main(): Promise<void> {
  console.log('\n########## zx_20261202_1 S7 · 设备云 SPI 与终端设备目录 ##########');
  console.log('\n=== D1 注册与接线 ===');
  await groupD1();
  console.log('\n=== D2 列表映射 ===');
  await groupD2();
  console.log('\n=== D3 命令映射与翻不出即拒 ===');
  await groupD3();
  console.log('\n=== D4 未适配明确错误码 ===');
  groupD4();
  console.log('\n=== D5 新增一家只改 provider 一处 ===');
  groupD5();
  console.log('\n=== D6 脱敏 4 键 ===');
  groupD6();
  console.log('\n=== D7 默认不授 ===');
  groupD7();
  console.log('\n=== D8 接线 ===');
  groupD8();

  // 收尾：注销测试注册，避免影响同进程后续套件（生产注册在装配面）。
  unregisterDeviceProvider('midea');
  unregisterDeviceProvider('miot');

  console.log('\n=== P1–P5 build 标识（不传 distDir：本套件不要求先 tsup）===');
  checkBuildPins(ok);

  console.log('\n  · 口径：验收④「控制四关各 1 条用例」由既有 device 套件覆盖，本套件只证 Provider 侧「翻不出即拒」。');
}

main()
  .then(() => {
    console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} rr_zx_20261202_4_s7: ${pass} 通过 / ${fail} 失败\n`);
    process.exit(fail === 0 ? 0 : 1);
  })
  .catch((e) => {
    console.error(`  FAIL 套件异常中断 — ${(e as Error)?.message || String(e)}`);
    console.log(`\nFAIL rr_zx_20261202_4_s7: ${pass} 通过 / ${fail + 1} 失败\n`);
    process.exit(1);
  });

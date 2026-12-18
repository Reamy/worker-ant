/**
 * zx_20261202_8（维特根斯坦·意义即使用 / 管子·度量衡）: **团队包**（声明式资产包）的
 * 解析 / 组装 / 安装 / 卸载。团队包 = `manifest` + 一组岗位/模板，是共享库上的一个可安装单元。
 *
 * 边界（与方案 §5 同尺）：
 *   · 纯判据 + DB 窄接口（零 electron / 零 fetch），rr 可 node:sqlite 直跑；
 *   · 安装 = 一个事务内**复用** `importItem`（岗位仍走 `importPositionPackage`，经验一律 pending）；
 *   · 缺依赖整包拒（`knownMcp === null` 表示注册表不可读 ⇒ 放行 + 警告，与 mcp-server-registry 同尺）；
 *   · 卸载只删登记、不删组件（组件可能已被用户改过）。
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  buildPositionPackage,
  parsePositionPackage,
  type PositionPackage,
} from './position-package.js';
import { importItem, readShareableSkill, type TeamLibraryDb } from './team-library.js';
import { createProjectSkillDraft } from './project-skills.js';
import type { PositionDb as PositionDbLike } from './positions.js';
import type { TeamItem } from '@worker-ant/shared-types';

export const BUNDLE_FORMAT = 'worker-ant-bundle';
export const BUNDLE_FORMAT_VERSION = 3;
/** 接受的格式版本：v1（无角色位，旧包）、v2（带 `position` 角色位）、v3（新增 `components.skills`）。 */
export const BUNDLE_FORMAT_VERSIONS = [1, 2, 3] as const;
export type BundleFormatVersion = (typeof BUNDLE_FORMAT_VERSIONS)[number];

export interface BundleTemplateComponent {
  name: string;
  category: string;
  description: string;
  subtasks: unknown[];
  keywords: unknown[];
}

/** zx_20261218_10：团队包内的技能组件（与本机可分享技能同一形状；导入落目标项目 draft）。 */
export interface BundleSkillComponent {
  name: string;
  description: string;
  steps: string[];
}

export interface WorkerAntBundle {
  format: typeof BUNDLE_FORMAT;
  formatVersion: BundleFormatVersion;
  manifest: {
    id: string;
    version: string;
    name: string;
    description: string;
    minAppVersion?: string;
    requires: { mcpServers: string[] };
  };
  components: {
    positions: PositionPackage[];
    templates: BundleTemplateComponent[];
    skills: BundleSkillComponent[];
  };
}

export type BundleResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

/** 安装需要事务原语：better-sqlite3 原生有；node:sqlite 由 `withTransaction` 挂上。 */
export interface BundleDb extends TeamLibraryDb {
  transaction?<T>(fn: () => T): () => T;
}

export interface BundleComponentResult {
  kind: 'position' | 'template' | 'skill';
  id: string;
  target: string;
}

export type InstallBundleResult =
  | { ok: true; installedId: string; manifestId: string; components: BundleComponentResult[]; warnings: string[] }
  | { ok: false; code: string; message: string };

export interface InstallBundleInput {
  /** 已解析对象，或原始 JSON 文本。 */
  body: unknown;
  sourceNodeId: string;
  remoteItemId?: string;
  appVersion: string;
  /** 已注册的 MCP server 名；`null` = 注册表不可读（放行 + 警告）。 */
  knownMcp: string[] | null;
  /** zx_20261218_10：含技能组件时的目标项目（技能落该项目待审批草案；无技能可省略）。 */
  projectId?: string | null;
}

export interface BuildBundleInput {
  name: string;
  version?: string;
  description?: string;
  minAppVersion?: string;
  requiresMcpServers?: string[];
  positionIds: string[];
  templateIds: string[];
  /** zx_20261218_10：本机技能 id（项目/全局已批准技能）随团队包一起走。 */
  skillIds?: string[];
  /**
   * zx_20261203_3：模板本地 id → 每步角色名（岗位名）。
   *   · 非空字符串 = 设该步角色（必须 ∈ 本包岗位名，否则整包拒）；
   *   · `null` = 显式「继承/自动」——清掉模板原有的 `position`；
   *   · `undefined` / 越界 = 不改该步。
   */
  templateRoles?: Record<string, Array<string | null | undefined>>;
}

export interface BundleComponentRecord {
  kind: string;
  id: string;
  target: string;
}

export interface InstalledBundleRow {
  id: string;
  remoteItemId: string;
  manifestId: string;
  name: string;
  version: string;
  sourceNodeId: string;
  installedAt: string;
  components: BundleComponentRecord[];
}

export type UninstallBundleResult =
  | { ok: true; components: BundleComponentRecord[]; note: string }
  | { ok: false; code: string; message: string };

function bad(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message };
}

/** 稳定内容哈希：中文名也能得到稳定 id。 */
function stableSlug(name: string): string {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (ascii) return ascii.slice(0, 64);
  return `bundle-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function parseJsonArray(v: unknown): unknown[] {
  if (typeof v !== 'string') return asArray(v);
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toComponentRecords(v: unknown): BundleComponentRecord[] {
  return asArray(v)
    .map((x) => {
      if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
      const o = x as Record<string, unknown>;
      const id = str(o.id);
      if (!id) return null;
      return { kind: str(o.kind), id, target: str(o.target) };
    })
    .filter((x): x is BundleComponentRecord => x !== null);
}

/**
 * `x.y.z` 三段比较（缺段按 0；非数字段按 0）。返回 -1 / 0 / 1。
 * 只用于 `minAppVersion` 这一个判据，不追求完整 semver（预发布标签不处理）。
 */
export function compareSemver(a: string, b: string): number {
  const pa = String(a || '').split('.').map((x) => Number.parseInt(x, 10));
  const pb = String(b || '').split('.').map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < 3; i++) {
    const x = Number.isFinite(pa[i]) ? (pa[i] as number) : 0;
    const y = Number.isFinite(pb[i]) ? (pb[i] as number) : 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** 校验并**规范**一个团队包对象（缺省字段按约定补齐；坏包零写入）。 */
export function validateBundle(raw: unknown): BundleResult<WorkerAntBundle> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('BAD_BODY', '团队包须为对象');
  const o = raw as Record<string, unknown>;
  if (o.format !== BUNDLE_FORMAT) return bad('BAD_FORMAT', `format 须为 ${BUNDLE_FORMAT}`);
  const fv = o.formatVersion;
  if (!(BUNDLE_FORMAT_VERSIONS as readonly unknown[]).includes(fv)) {
    return bad('BAD_VERSION', `不支持的格式版本：${String(fv)}（支持 ${BUNDLE_FORMAT_VERSIONS.join(' / ')}）`);
  }

  const m = o.manifest;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return bad('BAD_MANIFEST', '缺少 manifest');
  const mf = m as Record<string, unknown>;
  const id = str(mf.id).trim();
  const version = str(mf.version).trim();
  const name = str(mf.name).trim();
  if (!id) return bad('BAD_MANIFEST', 'manifest.id 不能为空');
  if (!version) return bad('BAD_MANIFEST', 'manifest.version 不能为空');
  if (!name) return bad('BAD_MANIFEST', 'manifest.name 不能为空');
  if (mf.minAppVersion !== undefined && typeof mf.minAppVersion !== 'string') {
    return bad('BAD_MANIFEST', 'manifest.minAppVersion 须为字符串');
  }
  const requiresRaw = mf.requires;
  const requires = requiresRaw && typeof requiresRaw === 'object' && !Array.isArray(requiresRaw)
    ? (requiresRaw as Record<string, unknown>)
    : {};
  if (requires.mcpServers !== undefined && !Array.isArray(requires.mcpServers)) {
    return bad('BAD_MANIFEST', 'requires.mcpServers 须为数组');
  }
  const mcpServers = asArray(requires.mcpServers)
    .map((x) => str(x).trim())
    .filter(Boolean);

  const c = o.components;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return bad('BAD_COMPONENTS', '缺少 components');
  const comp = c as Record<string, unknown>;
  const positionsRaw = asArray(comp.positions);
  const templatesRaw = asArray(comp.templates);
  const skillsRaw = asArray(comp.skills);
  if (positionsRaw.length === 0 && templatesRaw.length === 0 && skillsRaw.length === 0) {
    return bad('EMPTY', '团队包至少要包含一个岗位、模板或技能');
  }

  const positions: PositionPackage[] = [];
  for (const p of positionsRaw) {
    // 复用岗位包的**同一份**校验（kind/version/条数/长度）；坏包如实拒。
    const parsed = parsePositionPackage(JSON.stringify(p));
    if (!parsed.ok) return bad('BAD_POSITION', `岗位组件不合法：${parsed.message}`);
    positions.push(parsed.value);
  }

  const templates: BundleTemplateComponent[] = [];
  for (const t of templatesRaw) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) return bad('BAD_TEMPLATE', '模板组件须为对象');
    const tf = t as Record<string, unknown>;
    const tn = str(tf.name).trim();
    if (!tn) return bad('BAD_TEMPLATE', '模板组件缺少 name');
    templates.push({
      name: tn,
      category: str(tf.category) || 'shared',
      description: str(tf.description),
      subtasks: asArray(tf.subtasks),
      keywords: asArray(tf.keywords),
    });
  }

  const skills: BundleSkillComponent[] = [];
  for (const sk of skillsRaw) {
    if (!sk || typeof sk !== 'object' || Array.isArray(sk)) return bad('BAD_SKILL', '技能组件须为对象');
    const skf = sk as Record<string, unknown>;
    const sn = str(skf.name).trim();
    if (!sn) return bad('BAD_SKILL', '技能组件缺少 name');
    const steps = asArray(skf.steps).filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim());
    if (steps.length === 0) return bad('BAD_SKILL', `技能组件「${sn}」缺少 steps`);
    skills.push({ name: sn, description: str(skf.description), steps });
  }

  return {
    ok: true,
    value: {
      format: BUNDLE_FORMAT,
      formatVersion: fv as BundleFormatVersion,
      manifest: {
        id,
        version,
        name,
        description: str(mf.description),
        ...(str(mf.minAppVersion) ? { minAppVersion: str(mf.minAppVersion) } : {}),
        requires: { mcpServers },
      },
      components: { positions, templates, skills },
    },
  };
}

/** 从原始 JSON 文本解析团队包。 */
export function parseBundle(text: string): BundleResult<WorkerAntBundle> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return bad('BAD_JSON', '团队包不是合法 JSON');
  }
  return validateBundle(raw);
}

/** 从本机岗位/模板组装团队包（不落库、不上传）。 */
export function buildBundle(db: TeamLibraryDb, input: BuildBundleInput): BundleResult<WorkerAntBundle> {
  const name = str(input.name).trim();
  if (!name) return bad('BAD_INPUT', '团队包名称不能为空');
  const version = str(input.version).trim() || '1.0.0';
  const positionIds = [...new Set((input.positionIds || []).map((x) => str(x).trim()).filter(Boolean))];
  const templateIds = [...new Set((input.templateIds || []).map((x) => str(x).trim()).filter(Boolean))];
  const skillIds = [...new Set((input.skillIds || []).map((x) => str(x).trim()).filter(Boolean))];
  if (positionIds.length === 0 && templateIds.length === 0 && skillIds.length === 0) {
    return bad('EMPTY', '团队包至少要包含一个岗位、模板或技能');
  }

  const positions: PositionPackage[] = [];
  for (const id of positionIds) {
    const r = buildPositionPackage(db as unknown as PositionDbLike, id);
    if (!r.ok) return bad(r.code, `岗位 ${id} 无法打包：${r.message}`);
    positions.push(r.value.package);
  }
  // zx_20261203_3：角色必须属于本包岗位（打包即自包含）。
  const positionNames = new Set(positions.map((p) => str(p.position?.name).trim()).filter(Boolean));

  const templates: BundleTemplateComponent[] = [];
  for (const id of templateIds) {
    const row = db
      .prepare('SELECT name, category, description, subtasks, keywords FROM wa_task_templates WHERE id = ?')
      .get(id) as
      | { name?: string; category?: string; description?: string; subtasks?: string; keywords?: string }
      | undefined;
    if (!row) return bad('NOT_FOUND', `模板不存在：${id}`);
    const templateName = str(row.name).trim() || '(未命名模板)';
    // 作者在对话框里逐步骤选的角色覆盖；越界/空值不改该步。
    const roles = Array.isArray(input.templateRoles?.[id]) ? input.templateRoles![id]! : [];
    const subtasks = parseJsonArray(row.subtasks).map((s, index) => {
      const step = s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : null;
      if (!step) return s;
      const role = roles[index];
      if (role === null) {
        // 显式「继承/自动」：清掉模板原有的角色位。
        const rest = { ...step };
        delete rest.position;
        return rest;
      }
      const roleName = typeof role === 'string' ? role.trim() : '';
      return roleName ? { ...step, position: roleName } : step;
    });
    const asStep = (s: unknown): Record<string, unknown> =>
      s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : {};
    const badRoles: string[] = [];
    subtasks.forEach((s, index) => {
      const step = asStep(s);
      const role = str(step.position).trim();
      if (role && !positionNames.has(role)) badRoles.push(`第 ${index + 1} 步「${str(step.title)}」→ ${role}`);
    });
    if (badRoles.length > 0) {
      return bad('BAD_INPUT', `模板「${templateName}」的角色不在本包岗位里：${badRoles.join('；')}`);
    }
    // 单步模板不会进 `task:create` 的拆解闸（`subtasks.length >= 2`）⇒ 角色静默失效，故拒。
    const hasRole = subtasks.some((s) => str(asStep(s).position).trim() !== '');
    if (hasRole && subtasks.length < 2) {
      return bad('BAD_INPUT', `模板「${templateName}」只有 ${subtasks.length} 步：角色位需要 ≥2 步才会被 task:create 拆解`);
    }
    templates.push({
      name: templateName,
      category: str(row.category) || 'shared',
      description: str(row.description),
      subtasks,
      keywords: parseJsonArray(row.keywords),
    });
  }

  const skills: BundleSkillComponent[] = [];
  for (const id of skillIds) {
    try {
      const sk = readShareableSkill(db, id);
      skills.push({ name: sk.name, description: sk.description, steps: sk.steps });
    } catch (e) {
      return bad('BAD_SKILL', `技能 ${id} 无法打包：${(e as Error)?.message || String(e)}`);
    }
  }

  const requiresMcpServers = [...new Set((input.requiresMcpServers || []).map((x) => str(x).trim()).filter(Boolean))];
  return {
    ok: true,
    value: {
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      manifest: {
        id: stableSlug(name),
        version,
        name,
        description: str(input.description),
        ...(str(input.minAppVersion).trim() ? { minAppVersion: str(input.minAppVersion).trim() } : {}),
        requires: { mcpServers: requiresMcpServers },
      },
      components: { positions, templates, skills },
    },
  };
}

/** 从所选岗位的 `mcp_json` 派生依赖默认值（供新建表单预填，作者可增删）。 */
export function deriveBundleMcpServers(db: TeamLibraryDb, positionIds: string[]): string[] {
  const ids = [...new Set((positionIds || []).map((x) => str(x).trim()).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = new Set<string>();
  const stmt = db.prepare('SELECT mcp_json FROM wa_positions WHERE id = ?');
  for (const id of ids) {
    const row = stmt.get(id) as { mcp_json?: string } | undefined;
    for (const name of parseJsonArray(row?.mcp_json)) {
      const s = str(name).trim();
      if (s) out.add(s);
    }
  }
  return [...out];
}

/**
 * 安装团队包：校验 → 已装守卫 → 版本 → 依赖 → 一个事务内逐组件 `importItem` → 写登记。
 * 任一组件失败整包回滚（`importPositionPackage` 走 `inTransaction`，不在内层再开事务）。
 */
export function installBundle(db: BundleDb, input: InstallBundleInput): InstallBundleResult {
  const parsed = typeof input.body === 'string' ? parseBundle(input.body) : validateBundle(input.body);
  if (!parsed.ok) return parsed;
  const bundle = parsed.value;
  const manifest = bundle.manifest;

  // 0. 已装守卫：同 manifest_id 一律拒（防模板重复 INSERT 翻倍）。
  const existing = db
    .prepare('SELECT id FROM wa_installed_bundles WHERE manifest_id = ?')
    .get(manifest.id) as { id?: string } | undefined;
  if (existing?.id) {
    return bad('ALREADY_INSTALLED', '已安装该团队包；升级/重装请先卸载');
  }

  // 1. 最低应用版本。
  if (manifest.minAppVersion && compareSemver(input.appVersion, manifest.minAppVersion) < 0) {
    return bad(
      'APP_TOO_OLD',
      `该团队包要求应用版本 ≥ ${manifest.minAppVersion}（当前 ${input.appVersion}）`,
    );
  }

  // 2. 依赖：可读且缺 ⇒ 整包拒；不可读 ⇒ 放行 + 警告。
  const warnings: string[] = [];
  const required = manifest.requires.mcpServers;
  if (required.length > 0) {
    if (input.knownMcp === null) {
      warnings.push(`依赖未核验（MCP 注册表不可读）：${required.join('、')}`);
    } else {
      const known = new Set(input.knownMcp);
      const missing = required.filter((n) => !known.has(n));
      if (missing.length > 0) {
        return bad('MISSING_DEPS', `缺少依赖的 MCP server：${missing.join('、')}`);
      }
    }
  }

  // zx_20261218_10：含技能组件 ⇒ 必须指定目标项目（技能依附项目、落待审批草案）。
  const targetProjectId = str(input.projectId).trim();
  if (bundle.components.skills.length > 0 && !targetProjectId) {
    return bad('SKILL_TARGET_REQUIRED', '该团队包含技能组件，安装前请先选择目标项目（技能落为目标项目的待审批草案）');
  }

  // 3. 原子写入：必须有事务原语（不允许"装一半"）。
  //    直接以 `db.transaction(fn)` 调用以保留 `this`；node:sqlite 由 `withTransaction` 挂同形方法。
  const txFn = (db as { transaction?: unknown }).transaction;
  if (typeof txFn !== 'function') {
    return bad('NO_TRANSACTION', '数据库不支持事务，拒绝非原子安装');
  }

  const installedId = randomUUID();
  const components: BundleComponentResult[] = [];
  try {
    const run = (db as { transaction: <T>(fn: () => T) => () => T }).transaction(() => {
      for (const position of bundle.components.positions) {
        const item: TeamItem = {
          id: '',
          kind: 'position',
          title: str(position.position?.name) || '(未命名岗位)',
          body: position as unknown as Record<string, unknown>,
          source_node_id: input.sourceNodeId,
          created_at: '',
          updated_at: '',
        };
        const r = importItem(db, item, { inTransaction: true });
        components.push({ kind: 'position', id: r.id, target: r.target });
      }
      for (const template of bundle.components.templates) {
        const item: TeamItem = {
          id: '',
          kind: 'template',
          title: template.name,
          body: template as unknown as Record<string, unknown>,
          source_node_id: input.sourceNodeId,
          created_at: '',
          updated_at: '',
        };
        const r = importItem(db, item);
        components.push({ kind: 'template', id: r.id, target: r.target });
      }
      for (const skill of bundle.components.skills) {
        const r = createProjectSkillDraft(db as never, {
          projectId: targetProjectId,
          name: skill.name,
          description: skill.description,
          steps: skill.steps,
          source: 'team_library',
        });
        if (!r.ok) {
          if (r.code === 'DUPLICATE') {
            warnings.push(`技能已存在跳过：${skill.name}`);
            continue;
          }
          throw new Error(`技能导入失败（${skill.name}）：${r.message}`);
        }
        components.push({ kind: 'skill', id: r.skill.id, target: 'wa_project_skills' });
      }
      db.prepare(
        `INSERT INTO wa_installed_bundles
           (id, remote_item_id, manifest_id, name, version, source_node_id, component_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        installedId,
        input.remoteItemId || '',
        manifest.id,
        manifest.name,
        manifest.version,
        input.sourceNodeId,
        JSON.stringify(components),
      );
    });
    run();
  } catch (e) {
    return bad('INSTALL_FAILED', (e as Error)?.message || String(e));
  }

  return { ok: true, installedId, manifestId: manifest.id, components, warnings };
}

/** 卸载：只删登记，组件保留（可能已被用户改过）。 */
export function uninstallBundle(db: TeamLibraryDb, installedId: string): UninstallBundleResult {
  const row = db
    .prepare('SELECT component_json FROM wa_installed_bundles WHERE id = ?')
    .get(installedId) as { component_json?: string } | undefined;
  if (!row) return bad('NOT_FOUND', '没有这条安装记录');
  db.prepare('DELETE FROM wa_installed_bundles WHERE id = ?').run(installedId);
  return {
    ok: true,
    components: toComponentRecords(parseJsonArray(row.component_json)),
    note: '已解除登记；组件保留（可能已被你改过，可自行删除）',
  };
}

/** 本机已装登记（按安装时间倒序）。 */
export function listInstalledBundles(db: TeamLibraryDb): InstalledBundleRow[] {
  const rows = db
    .prepare(
      `SELECT id, remote_item_id, manifest_id, name, version, source_node_id, installed_at, component_json
         FROM wa_installed_bundles ORDER BY installed_at DESC, id`,
    )
    .all() as Array<{
      id: string;
      remote_item_id: string;
      manifest_id: string;
      name: string;
      version: string;
      source_node_id: string;
      installed_at: string;
      component_json: string;
    }>;
  return rows.map((r) => ({
    id: r.id,
    remoteItemId: r.remote_item_id,
    manifestId: r.manifest_id,
    name: r.name,
    version: r.version,
    sourceNodeId: r.source_node_id,
    installedAt: r.installed_at,
    components: toComponentRecords(parseJsonArray(r.component_json)),
  }));
}


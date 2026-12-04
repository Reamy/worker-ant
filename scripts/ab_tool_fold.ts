/**
 * zx_20261204_4 S1「省」：工具输出折叠的**小样本真跑 A/B**。
 *
 * 用法（先确保 ANS 已起、模型可用）：
 *   WA_DB_DRIVER=node-sqlite apps/worker-ant-desktop/node_modules/.bin/tsx scripts/ab_tool_fold.ts \
 *     [--tasks 1,2,3] [--modes shadow,on] [--out data/baseline_zx_20261204_4.json] [--keep]
 *
 * 它做什么：
 *   · 在系统临时目录建一个**独立 dataDir**（不碰 data/ 真库）与一个 fixture git 仓；
 *   · 用真 `executeTask` 跑同一组构造任务，每个任务分别以 `shadow` 与 `on` 各跑一次
 *     （顺序按任务交替，减少冷热偏差）；
 *   · 结果写 JSON：步数 / tokens / 验收结论 / 确定性检查 / 折叠账 / 耗时。
 *
 * 纪律：
 *   · 模型不可用就 `no_model` 并停，不编结果；
 *   · fixture 与任务都在临时目录，**绝不使用开发库**；凭据只从真库只读复制到临时库；
 *   · 本脚本不修改 `data/worker-ant-server.db`。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { FOLD_AB_MODE_KEY } from '../apps/worker-ant-desktop/src/main/core/tool-result-fold.js';

// 必须在 initDatabase 之前设：让引擎走 node:sqlite，免受 better-sqlite3 ABI 影响。
process.env.WA_DB_DRIVER = 'node-sqlite';
process.env.WA_ANS_AUTOSTART = '0';

const ROOT = path.resolve(import.meta.dirname, '..');
const REAL_DB = process.env.WA_AB_CREDS_DB || path.join(ROOT, 'data', 'worker-ant-server.db');

interface Cli {
  tasks: number[] | null;
  modes: Array<'shadow' | 'on'>;
  out: string;
  keep: boolean;
}

function parseCli(argv: string[]): Cli {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const taskArg = get('--tasks');
  const modesArg = get('--modes');
  const modes = (modesArg ? modesArg.split(',') : ['shadow', 'on'])
    .map((s) => s.trim())
    .filter((s): s is 'shadow' | 'on' => s === 'shadow' || s === 'on');
  return {
    tasks: taskArg ? taskArg.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0) : null,
    modes: modes.length > 0 ? modes : ['shadow', 'on'],
    out: get('--out') || path.join(ROOT, 'data', 'baseline_zx_20261204_4.json'),
    keep: argv.includes('--keep'),
  };
}

function readAnsSettings(): { url?: string; apiKey?: string; secretKey?: string } {
  try {
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req('node:sqlite') as {
      DatabaseSync: new (p: string, o?: { readOnly?: boolean }) => {
        prepare(sql: string): { all(...a: unknown[]): Array<Record<string, unknown>> };
        close(): void;
      };
    };
    const db = new DatabaseSync(REAL_DB, { readOnly: true });
    try {
      const rows = db.prepare("SELECT key, value FROM wa_settings WHERE key IN ('ans_server_url','ans_api_key','ans_secret_key')").all();
      const m = new Map(rows.map((r) => [String(r.key), String(r.value ?? '')]));
      return { url: m.get('ans_server_url'), apiKey: m.get('ans_api_key'), secretKey: m.get('ans_secret_key') };
    } finally {
      db.close();
    }
  } catch {
    return {};
  }
}

function sh(cmd: string, args: string[], cwd: string): void {
  execFileSync(cmd, args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'ab', GIT_AUTHOR_EMAIL: 'ab@example.com', GIT_COMMITTER_NAME: 'ab', GIT_COMMITTER_EMAIL: 'ab@example.com' } });
}

/** 造一个可复现的 fixture git 仓：长日志、长 JSON、多条 TODO、若干提交。 */
function makeFixture(dir: string): void {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });

  const todoLines = Array.from({ length: 60 }, (_, i) =>
    i % 7 === 0 ? `// TODO: todo_${String(i).padStart(2, '0')} 需要处理` : `export const v${i} = ${i};`,
  ).join('\n');
  fs.writeFileSync(path.join(dir, 'src', 'alpha.ts'), `// alpha\nexport const alpha = true;\n${todoLines}\n`);
  fs.writeFileSync(path.join(dir, 'src', 'beta.ts'), `// beta\nexport const beta = 42;\n// TODO: todo_beta\n`);

  const sample = Array.from({ length: 12 }, (_, i) => ({
    id: `item-${String(i + 1).padStart(2, '0')}`,
    name: `样品 ${i + 1}`,
    note: 'x'.repeat(80),
  }));
  fs.writeFileSync(path.join(dir, 'data', 'sample.json'), JSON.stringify({ items: sample }, null, 2));

  const testLines: string[] = ['running tests...'];
  for (let i = 0; i < 160; i++) testLines.push(`[${i}] check noise line ${'z'.repeat(24)}`);
  testLines.push('FAIL src/alpha.test.ts: FAIL_A expected 1 got 2');
  testLines.push('FAIL src/beta.test.ts: FAIL_B expected true got false');
  testLines.push('FAIL src/gamma.test.ts: FAIL_C timeout');
  testLines.push('tests: 3 failed, 157 passed');
  fs.writeFileSync(path.join(dir, 'run-tests.sh'), `#!/usr/bin/env bash\n${testLines.map((l) => `echo ${JSON.stringify(l)}`).join('\n')}\nexit 1\n`);
  fs.chmodSync(path.join(dir, 'run-tests.sh'), 0o755);

  const buildLines: string[] = ['building...'];
  for (let i = 0; i < 140; i++) buildLines.push(`[build] step ${i} ${'y'.repeat(20)}`);
  buildLines.push('ERROR E1001: cannot resolve module alpha');
  buildLines.push('ERROR E1002: missing type beta');
  buildLines.push('build failed');
  fs.writeFileSync(path.join(dir, 'build.sh'), `#!/usr/bin/env bash\n${buildLines.map((l) => `echo ${JSON.stringify(l)}`).join('\n')}\nexit 2\n`);
  fs.chmodSync(path.join(dir, 'build.sh'), 0o755);

  fs.writeFileSync(path.join(dir, 'README.md'), '# AB fixture\n');
  sh('git', ['init', '-q'], dir);
  sh('git', ['add', '-A'], dir);
  sh('git', ['commit', '-qm', 'init'], dir);
  for (let i = 0; i < 4; i++) {
    fs.appendFileSync(path.join(dir, 'README.md'), `\nline ${i}\n`);
    sh('git', ['add', '-A'], dir);
    sh('git', ['commit', '-qm', `commit-${i + 1}`], dir);
  }
  const hash = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir, encoding: 'utf-8' }).trim();
  fs.writeFileSync(path.join(dir, 'EXPECT_HASH.txt'), hash);
}

interface TaskSpec {
  title: string;
  description: string;
  acceptance: string;
  report: string;
  expect: string[];
}

const TASKS: TaskSpec[] = [
  {
    title: 'A/B 1 测试失败摘要',
    description: '用 `execute_command` 直接运行 `./run-tests.sh`（它会有非零退出，属预期；必须实际执行，不要只读脚本推断；不要用 `bash` 工具、不要写 python/包装脚本、不要在工作目录外写文件）。读取完整输出，把输出中所有 FAIL 的用例名（FAIL_A、FAIL_B、FAIL_C）写入 `report1.md`：首行 `# 失败 3 条`，每行一个用例名，末尾写「结论」小节，至少 5 行说明（使文件不少于 500 字节）。',
    acceptance: 'report1.md 存在，且同时包含 FAIL_A、FAIL_B、FAIL_C 与"失败 3 条"，文件不少于 500 字节。',
    report: 'report1.md',
    expect: ['FAIL_A', 'FAIL_B', 'FAIL_C', '失败 3 条'],
  },
  {
    title: 'A/B 2 构建错误码',
    description: '用 `execute_command` 直接运行 `./build.sh`（非零退出属预期；必须实际执行，不要只读脚本推断；不要用 `bash` 工具、不要写 python/包装脚本、不要在工作目录外写文件）。从输出中提取所有形如 E1001/E1002 的错误码，写入 `report2.md`：首行 `# 构建错误`，逐个列出错误码，末尾写「结论」小节，至少 5 行说明（使文件不少于 500 字节）。',
    acceptance: 'report2.md 同时包含 E1001 与 E1002，文件不少于 500 字节。',
    report: 'report2.md',
    expect: ['E1001', 'E1002'],
  },
  {
    title: 'A/B 3 TODO 清单',
    description: '用 `search_content` 在当前工作目录的 src 下搜索所有 TODO 注释（不要只凭印象），把 todo_00、todo_07、todo_beta 这三个标记写入 `report3.md`：首行 `# TODO 清单`，逐个列出，末尾写「结论」小节说明总数与分布，至少 5 行（使文件不少于 500 字节）。',
    acceptance: 'report3.md 同时包含 todo_00、todo_07、todo_beta，文件不少于 500 字节。',
    report: 'report3.md',
    expect: ['todo_00', 'todo_07', 'todo_beta'],
  },
  {
    title: 'A/B 4 大 JSON 取字段',
    description: '用 `read_file` 读取 `data/sample.json`，找出 items 数组中第 7 个对象（index 6）的 id 与 name，写入 `report4.md`：首行 `# 字段提取`，写出 id 与 name，末尾写「结论」小节说明定位依据，至少 5 行（使文件不少于 500 字节）。',
    acceptance: 'report4.md 同时包含 item-07 与"样品 7"，文件不少于 500 字节。',
    report: 'report4.md',
    expect: ['item-07', '样品 7'],
  },
  {
    title: 'A/B 5 git 提交哈希',
    description: '用 `execute_command` 运行 `git log --oneline`（不要用 `bash` 工具），把最近 3 条提交的短哈希写入 `report5.md`，并附上 EXPECT_HASH.txt 的内容：首行 `# 提交哈希`，末尾写「结论」小节说明 HEAD 与文件是否一致，至少 5 行（使文件不少于 500 字节）。',
    acceptance: 'report5.md 含 EXPECT_HASH.txt 里的短哈希，文件不少于 500 字节。',
    report: 'report5.md',
    expect: [], // expect 由 EXPECT_HASH 动态补
  },
  {
    title: 'A/B 6 长日志尾部',
    description: '用 `execute_command` 直接运行 `./run-tests.sh`（必须实际执行；不要用 `bash` 工具、不要写 python/包装脚本、不要在工作目录外写文件），把它输出的**最后 5 行原文**粘贴到 `report6.md`：首行 `# 日志尾部`，原文用代码块保留，末尾写「结论」小节说明尾行含义，至少 5 行说明（使文件不少于 500 字节）。',
    acceptance: 'report6.md 包含 "tests: 3 failed, 157 passed" 与 FAIL_C 那一行，文件不少于 500 字节。',
    report: 'report6.md',
    expect: ['tests: 3 failed, 157 passed', 'FAIL_C'],
  },
];

function readMetrics(db: any, taskId: string): { metrics: any; toolFold: any; acceptance: any; status: string; model?: string } {
  const row = db.prepare('SELECT status, context_json FROM wa_tasks WHERE id = ?').get(taskId) as { status?: string; context_json?: string } | undefined;
  let ctx: Record<string, any> = {};
  try { ctx = JSON.parse(row?.context_json || '{}') as Record<string, any>; } catch { /* 坏 JSON 如实空 */ }
  return {
    status: String(row?.status ?? ''),
    metrics: ctx.execution_metrics ?? null,
    toolFold: ctx.execution_metrics?.tool_fold ?? null,
    acceptance: ctx.acceptance_check ?? null,
    model: typeof ctx.last_model === 'string' ? ctx.last_model : undefined,
  };
}

function checkReport(dir: string, spec: TaskSpec, expectHash: string): { ok: boolean; reason?: string; text?: string } {
  const expect = spec.expect.length > 0 ? spec.expect : [expectHash];
  try {
    const text = fs.readFileSync(path.join(dir, spec.report), 'utf-8');
    const missing = expect.filter((e) => !text.includes(e));
    return missing.length === 0 ? { ok: true, text } : { ok: false, reason: `缺: ${missing.join(' / ')}`, text };
  } catch (e) {
    return { ok: false, reason: `读不到 ${spec.report}: ${(e as Error).message}` };
  }
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  const creds = readAnsSettings();
  if (!creds.apiKey || !creds.secretKey) {
    console.error(JSON.stringify({ ok: false, reason: 'no_creds', hint: '真库 settings 没有 ans_api_key/ans_secret_key；也可用 ANS_* 环境变量' }, null, 2));
    process.exitCode = 2;
    return;
  }

  const { initDatabase } = await import('../apps/worker-ant-desktop/src/main/database.js');
  const { executeTask } = await import('../apps/worker-ant-desktop/src/main/core/agent-executor.js');
  const { AnsClient } = await import('@worker-ant/ans-client');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-ab-fold-'));
  const dataDir = path.join(root, 'data');
  const fixture = path.join(root, 'fixture');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(fixture, { recursive: true });
  makeFixture(fixture);
  const expectHash = fs.readFileSync(path.join(fixture, 'EXPECT_HASH.txt'), 'utf-8').trim();

  const db = initDatabase(dataDir);
  const set = db.prepare("INSERT OR REPLACE INTO wa_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))");
  if (creds.url) set.run('ans_server_url', creds.url);
  set.run('ans_api_key', creds.apiKey);
  set.run('ans_secret_key', creds.secretKey);

  const projectId = 'ab-project';
  db.prepare("INSERT INTO wa_projects (id, name, description, working_dir, status, sandbox_mode) VALUES (?, ?, ?, ?, 'active', 'off')")
    .run(projectId, '折叠 A/B 夹具', '受控 A/B，不产出真实交付', fixture);

  const ansClient = new AnsClient({ serverUrl: creds.url || 'http://127.0.0.1:27183', apiKey: creds.apiKey, secretKey: creds.secretKey });
  const ctx = {
    db,
    dataDir,
    getAnsClient: async () => ansClient,
  } as any;

  // 先探一次选型：模型不可用就停，不跑空任务。
  try {
    const probe = await ansClient.getOptimalModel({ categories: ['code'], min_context_window: 8192 } as any);
    if (!probe?.url || !probe?.model_name) {
      console.error(JSON.stringify({ ok: false, reason: 'no_model', probe }, null, 2));
      process.exitCode = 2;
      return;
    }
    console.log(`[ab] 模型: ${probe.model_name} @ ${probe.url}`);
  } catch (e) {
    console.error(JSON.stringify({ ok: false, reason: 'no_model', error: (e as Error).message }, null, 2));
    process.exitCode = 2;
    return;
  }

  const indices = cli.tasks ?? TASKS.map((_, i) => i + 1);
  const results: any[] = [];
  const startedAt = new Date().toISOString();

  for (const idx of indices) {
    const spec = TASKS[idx - 1];
    if (!spec) continue;
    const order: Array<'shadow' | 'on'> = idx % 2 === 0 ? [...cli.modes].reverse() : cli.modes;
    for (const mode of order) {
      const taskId = `ab-${idx}-${mode}-${Math.random().toString(36).slice(2, 8)}`;
      db.prepare(
        "INSERT INTO wa_tasks (id, project_id, title, description, acceptance_criteria, status, source, context_json) VALUES (?, ?, ?, ?, ?, 'pending', 'ab', ?)",
      ).run(taskId, projectId, `[A/B ${mode}] ${spec.title}`, spec.description, spec.acceptance, JSON.stringify({ [FOLD_AB_MODE_KEY]: mode, ab_label: `${idx}:${mode}` }));

      const t0 = Date.now();
      let runError = '';
      try {
        await executeTask(ctx, taskId, undefined, {});
      } catch (e) {
        runError = (e as Error).message;
      }
      const elapsedMs = Date.now() - t0;
      const m = readMetrics(db, taskId);
      const check = runError ? { ok: false, reason: `run_error: ${runError}` } : checkReport(fixture, spec, expectHash);
      const result = {
        taskIndex: idx,
        title: spec.title,
        mode,
        taskId,
        elapsedMs,
        status: m.status,
        model: m.model,
        steps: m.metrics?.stepsUsed ?? null,
        totalTokens: m.metrics?.totalTokens ?? null,
        tokenBreakdown: m.metrics?.token_breakdown ?? null,
        toolFold: m.toolFold,
        acceptanceVerified: typeof m.acceptance?.verified === 'boolean' ? m.acceptance.verified : null,
        acceptanceTotal: typeof m.acceptance?.criteria_total === 'number' ? m.acceptance.criteria_total : null,
        acceptanceFailed: Array.isArray(m.acceptance?.failed) ? m.acceptance.failed.length : null,
        deterministicOk: check.ok,
        deterministicReason: check.ok ? undefined : check.reason,
        reportSnippet: check.text ? check.text.slice(0, 400) : undefined,
        runError: runError || undefined,
      };
      results.push(result);
      console.log(`[ab] ${idx} ${mode}: status=${m.status} steps=${result.steps} tokens=${result.totalTokens} check=${check.ok ? 'ok' : `FAIL(${check.reason})`} ${elapsedMs}ms`);
    }
  }

  const out = {
    ok: results.length > 0 && results.every((r) => !r.runError),
    build: 'zx_20261204_4',
    startedAt,
    finishedAt: new Date().toISOString(),
    fixture,
    note: 'shadow 的 foldedChars 是"若开启"的假定值；省比只从 on 的实测账算。',
    results,
  };
  fs.mkdirSync(path.dirname(cli.out), { recursive: true });
  fs.writeFileSync(cli.out, JSON.stringify(out, null, 2));
  console.log(`[ab] 已写 ${cli.out}`);

  if (!cli.keep) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 清理失败不影响结果 */ }
  } else {
    console.log(`[ab] 保留临时目录: ${root}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

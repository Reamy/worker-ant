/** zx_20261210_2 S4：人工完成同步方案里程碑（I15）。 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { writeMilestoneDone } from '../apps/worker-ant-desktop/src/main/core/task-accounting.js';

let pass=0, fail=0;
const ok=(c:boolean,l:string,d?:string)=>{ if(c){pass++;console.log(`  ok ${l}${d?` — ${d}`:''}`)}else{fail++;console.error(`  FAIL ${l}${d?` — ${d}`:''}`)} };
const eq=(a:unknown,b:unknown,l:string)=>ok(JSON.stringify(a)===JSON.stringify(b),l,`${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

function main(): void {
  checkBuildPins(ok);
  const pipc = fs.readFileSync(path.join(__dirname,'..','apps/worker-ant-desktop/src/main/ipc/project.ipc.ts'),'utf-8');
  ok(pipc.includes('writeMilestoneDone') && /writeMilestoneDone\(db as unknown as/.test(pipc), '人工完成出口接线 writeMilestoneDone（S4）');

  const dataDir = fs.mkdtempSync(path.join(__dirname,'..','data','tmp_s4b_rr_'));
  try {
    const db = initDatabase(dataDir) as unknown as Parameters<typeof writeMilestoneDone>[0] & { prepare: Function };
    db.prepare("INSERT INTO wa_projects (id,name,status) VALUES ('p','p','active')").run();
    db.prepare("INSERT INTO wa_tasks (id,project_id,title,status) VALUES ('plan','p','zx_20261209_1 方案','completed')").run();
    db.prepare("INSERT INTO wa_tasks (id,project_id,title,status) VALUES ('impl','p','S1 任务详情五状态卡','completed')").run();
    db.prepare("INSERT INTO wa_plan_milestones (id,project_id,plan_task_id,milestone,status) VALUES ('m1','p','plan','S1','pending')").run();
    const emits: unknown[] = [];
    const link = writeMilestoneDone(db as never, 'impl', { scheme_ref: { plan_task_id: 'plan' } }, (e) => emits.push(e));
    eq(link?.milestone, 'S1', '按 scheme_ref 解析到 S1');
    const row = db.prepare("SELECT status, implemented_by_task_id FROM wa_plan_milestones WHERE id='m1'").get() as { status?: string; implemented_by_task_id?: string };
    eq([row.status, row.implemented_by_task_id], ['done','impl'], '里程碑置 done + 落地任务');
    eq((emits as Array<{ milestone?: string }>)[0]?.milestone, 'S1', '变更事件发出');
    // 反证：无方案引用的普通任务不误置
    db.prepare("INSERT INTO wa_tasks (id,project_id,title,status) VALUES ('plain','p','随便一个任务','completed')").run();
    eq(writeMilestoneDone(db as never, 'plain', {}, () => {}), null, '无方案引用 ⇒ 不误置');
  } finally { try{fs.rmSync(dataDir,{recursive:true,force:true})}catch{} }
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if(fail>0) process.exit(1);
}
main();

/** zx_20261210_2 S3：ghost 回收文案引用最近看门狗（I11）。 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { initDatabase } from '../apps/worker-ant-desktop/src/main/database.js';
import { reclaimStaleExecutingTask } from '../apps/worker-ant-desktop/src/main/core/self-healing-monitor.js';

let pass=0, fail=0;
const ok=(c:boolean,l:string,d?:string)=>{ if(c){pass++;console.log(`  ok ${l}${d?` — ${d}`:''}`)}else{fail++;console.error(`  FAIL ${l}${d?` — ${d}`:''}`)} };

function main(): void {
  checkBuildPins(ok);
  const src=fs.readFileSync(path.join(__dirname,'..','apps/worker-ant-desktop/src/main/core/self-healing-monitor.ts'),'utf-8');
  ok(src.includes('recentWatchdogNote') && src.includes('pauseTask(db, { taskId: task.id, reason: PAUSE_REASON_EXEC_TIMEOUT, note: staleNote })'),
    '自愈回收接线：无句柄时引用看门狗事实');

  const dataDir=fs.mkdtempSync(path.join(__dirname,'..','data','tmp_s3b_rr_'));
  try {
    const db=initDatabase(dataDir) as any;
    db.prepare("INSERT INTO wa_projects (id,name,status) VALUES ('p','p','active')").run();
    db.prepare("INSERT INTO wa_tasks (id,project_id,title,status,updated_at) VALUES ('t','p','ghost 任务','executing',datetime('now','-20 minutes'))").run();
    db.prepare("INSERT INTO wa_event_log (id,event_id,event_type,aggregate_type,aggregate_id,aggregate_version,payload,metadata,occurred_at,created_at) VALUES (1,'e1','run.abort_sent','task','t',1,?, '{}', datetime('now'), datetime('now'))")
      .run(JSON.stringify({ taskId:'t', reason:'watchdog_idle_timeout', idleMs:190000 }));
    const reclaimed=reclaimStaleExecutingTask(db, { id:'t', title:'ghost 任务', project_id:'p', status:'executing', updated_at:'' });
    ok(reclaimed === true, 'ghost 任务被回收');
    const row=db.prepare("SELECT status, json_extract(context_json,'$.pause_reason') AS r, json_extract(context_json,'$.pause_note') AS n FROM wa_tasks WHERE id='t'").get() as {status?:string;r?:string;n?:string};
    ok(row.status==='paused' && row.r==='exec_timeout', '落 paused/exec_timeout', JSON.stringify(row));
    ok(String(row.n||'').includes('watchdog_idle_timeout') && String(row.n||'').includes('无执行体'), '附注引用看门狗事实（非只说执行超时）', String(row.n));
  } finally { try{fs.rmSync(dataDir,{recursive:true,force:true})}catch{} }
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if(fail>0) process.exit(1);
}
main();

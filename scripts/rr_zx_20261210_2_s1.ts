/** zx_20261210_2 S1：模型不可用可诊断（I3）。 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuildPins } from './lib/rr-pins.js';
import { defaultModelHealth } from '../apps/worker-ant-desktop/renderer/src/lib/model-default-health.js';

let pass=0, fail=0;
const ok=(c:boolean,l:string,d?:string)=>{ if(c){pass++;console.log(`  ok ${l}${d?` — ${d}`:''}`)}else{fail++;console.error(`  FAIL ${l}${d?` — ${d}`:''}`)} };
const eq=(a:unknown,b:unknown,l:string)=>ok(JSON.stringify(a)===JSON.stringify(b),l,`${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
const rd=(p:string)=>fs.readFileSync(path.join(__dirname,'..',p),'utf-8');

function main(): void {
  checkBuildPins(ok);
  const models=[
    { name:'deepseek-v4-flash', enabled:0, capabilities:'["chat","function-calling"]' },
    { name:'glm-5.3-flash', enabled:1, capabilities:'["chat","function-calling","vision"]' },
    { name:'noep', enabled:1, has_endpoint:false, capabilities:'["chat"]' },
    { name:'embed', enabled:1, capabilities:'["embedding"]' },
  ];
  console.log('\n【A】默认模型健康判据');
  eq(defaultModelHealth('', models), { unhealthy:false, reason:'', suggestion:null }, '空默认 ⇒ 健康（自动选型）');
  eq(defaultModelHealth('deepseek-v4-flash', models), { unhealthy:true, reason:'默认模型「deepseek-v4-flash」已停用', suggestion:'glm-5.3-flash' }, '停用默认 ⇒ 不健康 + 建议可用项');
  eq(defaultModelHealth('ghost-model', models), { unhealthy:true, reason:'默认模型「ghost-model」不在模型列表中', suggestion:'glm-5.3-flash' }, '不存在 ⇒ 不健康 + 建议');
  eq(defaultModelHealth('noep', models), { unhealthy:true, reason:'默认模型「noep」没有可用端点', suggestion:'glm-5.3-flash' }, '无端点 ⇒ 不健康');
  eq(defaultModelHealth('glm-5.3-flash', models), { unhealthy:false, reason:'', suggestion:null }, '可用默认 ⇒ 健康');
  ok(defaultModelHealth('deepseek-v4-flash', models).suggestion === 'glm-5.3-flash', '建议项只选 enabled+有端点+chat（跳过 embedding）');

  console.log('\n【B】接线');
  const page=rd('apps/worker-ant-desktop/renderer/src/pages/ModelsPage.tsx');
  ok(page.includes('defaultModelHealth') && page.includes('默认模型不可用') && page.includes('改指可用项'), '模型页有显著告警与一键改指');
  const exe=rd('apps/worker-ant-desktop/src/main/core/agent-executor.ts');
  const pauseSrc=rd('apps/worker-ant-desktop/src/main/core/pause-task.ts');
  ok(exe.includes('buildSdkFailureHint') && /端点无响应或疑似上游配额耗尽/.test(pauseSrc) && /上次成功模型/.test(pauseSrc),
    'SDK 暂停文案点名疑似配额耗尽 + 上次成功模型（实现落 pause-task.ts）');
  console.log(`\n汇总：${pass} 通过 / ${fail} 失败`);
  if(fail>0) process.exit(1);
}
main();

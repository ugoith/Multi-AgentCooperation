import fs from 'node:fs/promises';
import path from 'node:path';
import { duoHome, projectKey, uuid, atomicJson, jsonRead, inside } from './common.mjs';

export async function createRun(request) {
  const id=`${new Date().toISOString().replace(/[:.]/g,'-')}-${uuid().slice(0,8)}`;
  const dir=path.join(duoHome(),'runs',projectKey(request.project),id);
  await fs.mkdir(dir,{recursive:true});
  const run={id,dir,request:{...request,runId:id,createdAt:new Date().toISOString()},state:{runId:id,status:'prepared',stage:'prepared',sequence:0,ownerPid:process.pid,createdAt:new Date().toISOString(),calls:0,validation:'pending',acceptance:'not-applicable'},sequence:0};
  await atomicJson(path.join(dir,'request.json'),run.request,{exclusive:true});await saveState(run);
  await atomicJson(path.join(duoHome(),'run-index',`${id}.json`),{id,dir,project:request.project},{exclusive:true});return run;
}
export async function findRun(selector) {
  let dir;if(path.isAbsolute(selector))dir=path.resolve(selector);else {if(!/^[A-Za-z0-9-]+$/.test(selector))throw new Error('非法 runId');dir=(await jsonRead(path.join(duoHome(),'run-index',`${selector}.json`))).dir;}
  if(!inside(path.join(duoHome(),'runs'),dir))throw new Error('运行目录必须位于 DUO_HOME/runs');
  return {dir,id:path.basename(dir),request:await jsonRead(path.join(dir,'request.json')),state:await jsonRead(path.join(dir,'state.json'))};
}
export async function saveState(run,patch={}){Object.assign(run.state,patch,{updatedAt:new Date().toISOString()});await atomicJson(path.join(run.dir,'state.json'),run.state);}
export async function event(run,type,data={}) {run.sequence++;await fs.appendFile(path.join(run.dir,'events.jsonl'),JSON.stringify({sequence:run.sequence,time:new Date().toISOString(),type,...data})+'\n',{mode:0o600});run.state.sequence=run.sequence;}
export async function publish(run,result){await atomicJson(path.join(run.dir,'result.json'),result,{exclusive:true});await fs.writeFile(path.join(run.dir,'summary.md'),`# ${run.request.topic}\n\n${result.summary}\n\n运行：${run.id}\n\n模式：${run.request.mode} / ${run.request.strategy}\n\n`+result.rounds.map((r,i)=>`## 对方第 ${i+1} 轮\n\n${r.summary}\n\n${r.recommendations.map(x=>`- ${x}`).join('\n')}\n`).join('\n'),{flag:'wx',mode:0o600});await saveState(run,{status:'completed',stage:'completed',validation:'valid'});}

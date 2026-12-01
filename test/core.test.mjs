import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { start, cancelRun, resumeRun } from '../lib/core.mjs';
import { loadConfig, validateAgent } from '../lib/config.mjs';
import { findRun } from '../lib/runs.mjs';
import { atomicJson } from '../lib/common.mjs';
import { parsePeer } from '../lib/protocol.mjs';
import { execute } from '../lib/process.mjs';

const fake=fileURLToPath(new URL('./fixtures/fake-cli.mjs',import.meta.url));
let temp,prior;
beforeEach(async()=>{temp=await fs.mkdtemp(path.join(os.tmpdir(),'duo-test-'));prior=process.env.DUO_HOME;process.env.DUO_HOME=path.join(temp,'duo');await fs.mkdir(path.join(temp,'project'));await fs.mkdir(path.join(temp,'codex'));await fs.mkdir(path.join(temp,'claude'));await atomicJson(path.join(process.env.DUO_HOME,'config.json'),{agents:{claude:{executable:process.execPath,prefixArgs:[fake],configHome:path.join(temp,'claude'),model:'test-claude',effort:'high'},codex:{executable:process.execPath,prefixArgs:[fake],configHome:path.join(temp,'codex'),model:'test-codex',effort:'high'}},defaults:{maxExternalCalls:4}});});
afterEach(async()=>{delete process.env.FAKE_MODE;delete process.env.FAKE_TRANSCRIPT;if(prior===undefined)delete process.env.DUO_HOME;else process.env.DUO_HOME=prior;await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
test('config layers and per-model effort validation',async()=>{const project=path.join(temp,'project');await atomicJson(path.join(project,'.duo.json'),{agents:{codex:{effort:'medium'}}});await atomicJson(path.join(temp,'codex','models_cache.json'),{models:[{slug:'test-codex',supported_reasoning_levels:[{effort:'low'},{effort:'medium'}]}]});const loaded=await loadConfig(project);assert.equal(loaded.config.agents.codex.effort,'medium');await validateAgent(loaded.config,'codex');const override=await loadConfig(project,{agents:{codex:{effort:'high'}}});await assert.rejects(validateAgent(override.config,'codex'),/不支持/);});
test('dry-run creates no records or model calls',async()=>{const data=await start({mode:'discuss',agent:'claude',rounds:1,topic:'测试',project:path.join(temp,'project'),dryRun:true});assert.equal(data.dryRun,true);await assert.rejects(fs.access(path.join(process.env.DUO_HOME,'runs')));});
test('two-round Claude worker preserves contributions and records',async()=>{const p=path.join(temp,'host.md');await fs.writeFile(p,'主控独立分析');const result=await start({mode:'discuss',agent:'claude',topic:'测试',rounds:2,contribution:p,project:path.join(temp,'project'),timeout:10});assert.equal(result.result.rounds.length,2);const run=await findRun(result.runId);assert.equal(run.state.status,'completed');assert.equal(run.state.calls,2);assert.equal(await fs.readFile(path.join(result.dir,'contributions','host.md'),'utf8'),'主控独立分析');assert.equal((await resumeRun(result.runId)).result.runId,result.runId);});
test('Codex structured final JSON parsed without fake observed model',async()=>{const result=await start({mode:'discuss',agent:'codex',topic:'测试',rounds:1,project:path.join(temp,'project'),timeout:10});const peer=JSON.parse(await fs.readFile(path.join(result.dir,'contributions','peer-1.json')));assert.equal(peer.configuration.modelStatus,'unknown');assert.equal(result.result.summary,'真实夹具结果');});
test('review requires scope, preserves code snapshot, binary is excluded',async()=>{const project=path.join(temp,'project');await assert.rejects(start({mode:'review',agent:'claude',topic:'审查',project}),/明确/);await fs.writeFile(path.join(project,'a.cpp'),'int x = 1;');await fs.writeFile(path.join(project,'a.uasset'),Buffer.from([1,0,3]));const result=await start({mode:'review',agent:'claude',topic:'审查',project,files:['a.cpp','a.uasset'],timeout:10});const manifest=JSON.parse(await fs.readFile(path.join(result.dir,'inputs','manifest.json')));assert.equal(manifest.files.length,1);assert.equal(manifest.binary.length,1);assert.equal(result.result.independence,'prompt-enforced');assert.equal(await fs.readFile(path.join(project,'a.cpp'),'utf8'),'int x = 1;');});
test('known model mismatch leaves failed configuration decision',async()=>{process.env.FAKE_MODE='mismatch';let error;try{await start({mode:'discuss',agent:'claude',topic:'测试',rounds:1,project:path.join(temp,'project'),timeout:10});}catch(e){error=e;}assert.equal(error.code,'CONFIG_MISMATCH');const run=await findRun(error.runId);assert.equal(run.state.status,'awaiting-user');await assert.rejects(fs.access(path.join(run.dir,'result.json')));});
test('child failure preserves raw output and no retry',async()=>{process.env.FAKE_MODE='error';let error;try{await start({mode:'discuss',agent:'claude',topic:'测试',rounds:1,project:path.join(temp,'project'),timeout:10});}catch(e){error=e;}const run=await findRun(error.runId);assert.equal(run.state.calls,1);assert.equal(run.state.status,'failed');assert.match(await fs.readFile(path.join(run.dir,'raw','round-1.stderr.txt'),'utf8'),/provider refused/);});
test('snapshot rejects paths outside project',async()=>{await assert.rejects(start({mode:'review',agent:'claude',topic:'测试',files:['../config.json'],project:path.join(temp,'project'),timeout:10}),/越出项目/);});
test('result protocol rejects wrong request and invalid findings',()=>{const id='req';const value={requestId:id,snapshotHash:'hash',summary:'ok',recommendations:[],disagreements:[],limitations:[],readFiles:[],findings:[]};assert.equal(parsePeer(`DUO_RESULT_BEGIN ${id}\n${JSON.stringify(value)}\nDUO_RESULT_END ${id}`,id,'hash').summary,'ok');assert.throws(()=>parsePeer(`DUO_RESULT_BEGIN ${id}\n${JSON.stringify({...value,snapshotHash:'wrong'})}\nDUO_RESULT_END ${id}`,id,'hash'),/hash/);assert.equal(parsePeer('partial',id,'hash'),null);});
test('execute times out and kills owned child',async()=>{await assert.rejects(execute(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:250}),e=>e.code==='ETIMEDOUT');});
test('live Codex correlates only new assistant transcript result',async()=>{
  const project=path.join(temp,'project'),id='11111111-2222-3333-4444-555555555555';
  const folder=path.join(temp,'codex','sessions','2026','12','01');await fs.mkdir(folder,{recursive:true});
  const transcript=path.join(folder,`rollout-2026-12-01T00-00-00-${id}.jsonl`);
  await fs.writeFile(transcript,JSON.stringify({type:'session_meta',payload:{id,cwd:project,source:'cli'}})+'\n');
  await fs.writeFile(path.join(temp,'codex','session_index.jsonl'),JSON.stringify({id,thread_name:'协作测试',updated_at:new Date().toISOString()})+'\n');
  process.env.FAKE_TRANSCRIPT=transcript;
  const result=await start({mode:'discuss',agent:'codex',topic:'测试',rounds:1,strategy:'live',session:id,project,timeout:5});
  assert.equal(result.result.rounds.length,1);const run=await findRun(result.runId);assert.equal(run.state.calls,1);assert.equal(run.state.status,'completed');
});
test('live timeout retains request and recovery never requeues',async()=>{
  const project=path.join(temp,'project'),id='99999999-2222-3333-4444-555555555555';
  const folder=path.join(temp,'codex','sessions','2026','12','01');await fs.mkdir(folder,{recursive:true});
  const transcript=path.join(folder,`rollout-2026-12-01T00-00-00-${id}.jsonl`);
  await fs.writeFile(transcript,JSON.stringify({type:'session_meta',payload:{id,cwd:project,source:'cli'}})+'\n');
  await fs.writeFile(path.join(temp,'codex','session_index.jsonl'),JSON.stringify({id,thread_name:'等待测试',updated_at:new Date().toISOString()})+'\n');
  let error;try{await start({mode:'discuss',agent:'codex',topic:'测试',rounds:1,strategy:'live',session:id,project,timeout:1});}catch(e){error=e;}
  const run=await findRun(error.runId);assert.equal(run.state.status,'delivery_unknown');assert.equal(run.state.calls,1);
  const req=JSON.parse(await fs.readFile(path.join(run.dir,'request-1.json')));const peer={requestId:req.requestId,snapshotHash:req.snapshotHash,summary:'延迟结果',recommendations:[],disagreements:[],limitations:[],readFiles:[],findings:[]};
  await fs.appendFile(transcript,JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:`DUO_RESULT_BEGIN ${req.requestId}\n${JSON.stringify(peer)}\nDUO_RESULT_END ${req.requestId}`}]}})+'\n');
  const recovered=await resumeRun(error.runId,{timeout:2});assert.equal(recovered.result.summary,'延迟结果');assert.equal((await findRun(error.runId)).state.calls,1);
});
test('host transport prepares without model dispatch and reports pending',async()=>{
  const project=path.join(temp,'project'),id='77777777-2222-3333-4444-555555555555';const folder=path.join(temp,'codex','sessions');await fs.mkdir(folder,{recursive:true});const transcript=path.join(folder,`rollout-${id}.jsonl`);await fs.writeFile(transcript,JSON.stringify({type:'session_meta',payload:{id,cwd:project,source:'cli'}})+'\n');
  const prepared=await start({mode:'discuss',agent:'codex',topic:'测试',rounds:1,strategy:'live',transport:'host',session:id,project,timeout:3});assert.equal(prepared.dispatch.sessionId,id);assert.equal((await findRun(prepared.runId)).state.stage,'host-dispatch-required');await assert.rejects(fs.access(path.join(prepared.dir,'raw','dispatch-1.stdout.txt')));
  const req=JSON.parse(await fs.readFile(path.join(prepared.dir,'request-1.json')));const peer={requestId:req.requestId,snapshotHash:req.snapshotHash,summary:'宿主回传',recommendations:[],disagreements:[],limitations:[],readFiles:[],findings:[]};await fs.appendFile(transcript,JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:`DUO_RESULT_BEGIN ${req.requestId}\n${JSON.stringify(peer)}\nDUO_RESULT_END ${req.requestId}`}]}})+'\n');assert.equal((await resumeRun(prepared.runId,{timeout:3})).result.summary,'宿主回传');
});

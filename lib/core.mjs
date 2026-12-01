import fs from 'node:fs/promises';
import path from 'node:path';
import { uuid, hash, atomicJson, jsonRead, normalizeModel, duoHome } from './common.mjs';
import { loadConfig, validateAgent } from './config.mjs';
import { resolveSession } from './sessions.mjs';
import { snapshot, verifySnapshot } from './snapshot.mjs';
import { createRun, findRun, saveState, event, publish } from './runs.mjs';
import { buildPrompt } from './protocol.mjs';
import { runWorker, sendLive, waitLive } from './adapters.mjs';
import { processIdentity } from './process.mjs';

function processAlive(pid){try{process.kill(pid,0);return true;}catch{return false;}}
async function acquire(run){const lock=path.join(run.dir,'lock.json'),token=uuid(),identity=await processIdentity(process.pid);const payload={pid:process.pid,identity,token,time:Date.now()};
  try{await atomicJson(lock,payload,{exclusive:true});}catch(e){const old=await jsonRead(lock,{});const current=old.pid?await processIdentity(old.pid):null;if(old.pid&&processAlive(old.pid)&&(!old.identity||current===old.identity||current===null))throw new Error(`协作正在运行，PID=${old.pid}`);const reclaim=path.join(run.dir,'lock-reclaim');try{await fs.mkdir(reclaim);}catch{throw new Error('另一进程正在回收锁，请稍后重试');}try{const now=await jsonRead(lock,{});if(now.token!==old.token||now.pid!==old.pid)throw new Error('运行锁已变化，请稍后重试');await fs.rename(lock,lock+'.stale-'+uuid());await atomicJson(lock,payload,{exclusive:true});}finally{await fs.rmdir(reclaim);}}
  return async()=>{const current=await jsonRead(lock,{});if(current.token===token)await fs.rm(lock,{force:true});};}
function controlSignal(run,outer){const controller=new AbortController();const abort=()=>controller.abort(outer.reason||new Error('已取消'));outer?.addEventListener('abort',abort,{once:true});if(outer?.aborted)abort();const poll=setInterval(async()=>{try{await fs.access(path.join(run.dir,'cancel.request'));controller.abort(new Error('用户取消'));}catch{}},300);return {signal:controller.signal,close:()=>{clearInterval(poll);outer?.removeEventListener('abort',abort);}};}
async function saveRound(run,round,result){await atomicJson(path.join(run.dir,'contributions',`peer-${round}.json`),result,{exclusive:true});await event(run,'round-completed',{round,configuration:result.configuration,usage:result.usage});}
function output(run,rounds){return {runId:run.id,mode:run.request.mode,strategy:run.request.strategy,topic:run.request.topic,snapshotHash:run.request.snapshotHash,independence:run.request.mode==='review'?(run.request.strategy==='new'?'prompt-enforced':'contextual'):'not-applicable',summary:rounds.at(-1)?.summary||'',rounds,acceptance:'not-applicable',limitations:run.request.mode==='review'?['独立性由输入和工具约束支持，无法证明模型内部未受影响；未提供依赖与二进制资产未审查。']:[]};}

export async function start(options,{signal,onProgress=()=>{}}={}){
  if(process.env.DUO_WORKER==='1')throw new Error('duo worker 不能递归发起协作');
  const project=path.resolve(options.project||process.cwd()),agent=options.agent;
  if(!['discuss','review'].includes(options.mode))throw new Error('mode 必须是 discuss 或 review');
  if(!['claude','codex'].includes(agent))throw new Error('请用 --agent 指定 claude 或 codex');
  if(!options.topic?.trim())throw new Error('请提供 --topic 议题/验收说明');
  const strategy=options.strategy||'new';if(!['new','fork','live'].includes(strategy))throw new Error('strategy 必须是 new/fork/live');
  const overrides={agents:{[agent]:{}}};if(options.model)overrides.agents[agent].model=options.model;if(options.effort)overrides.agents[agent].effort=options.effort;
  const {config,sources}=await loadConfig(project,overrides);await validateAgent(config,agent);
  const rounds=options.mode==='review'?1:Number(options.rounds||config.defaults.rounds||2),timeout=Number(options.timeout||config.defaults.timeout||600);
  if(!Number.isInteger(rounds)||rounds<1||rounds>4)throw new Error('rounds 必须为 1–4');
  if(!Number.isFinite(timeout)||timeout<1||timeout>7200)throw new Error('timeout 必须为 1–7200 秒');
  const expectedCalls=rounds*(strategy==='live'&&agent==='claude'?2:1); // relay + receiving session
  if(expectedCalls>Number(config.defaults.maxExternalCalls))throw new Error(`预计 ${expectedCalls} 次外部模型调用超过 maxExternalCalls=${config.defaults.maxExternalCalls}；减少轮数或明确提高预算`);
  const files=options.files||[],context=options.context||[];
  if(options.mode==='review'&&!files.length)throw new Error('review 必须明确 --files 范围，不自动审查全部未提交改动');
  let session=null;if(strategy!=='new'){if(!options.session)throw new Error(`${strategy} 需要 --session，先运行 duo sessions 按主题选择`);session=await resolveSession(config,agent,options.session);}
  if(options.hostSession&&session?.id===options.hostSession)throw new Error('不能把当前主控会话作为调用目标；请选另一个智能体会话');
  if(strategy==='live'){
    if(!session.transcriptPath)throw new Error('目标没有可读取的结果通道，live 不可用');
    if(agent==='claude'&&!session.active)throw new Error('Claude live 目标不是已确认的活跃会话');
    if(options.model&&(!session.model||normalizeModel(options.model)!==normalizeModel(session.model)))throw new Error('live 无法验证/覆盖目标模型；如需覆盖请选择 fork');
    if(options.effort&&(!session.effort||options.effort!==session.effort))throw new Error('live 无法验证/覆盖目标思考深度；请省略 --effort 或选择 fork');
    // Live sessions may be busy; never inject into an unrelated in-flight task.
    if(['busy','running','active'].includes(session.status))throw new Error('目标会话正在执行其他任务；等待空闲后再发送，避免混入当前回合');
  }
  let contribution='';if(options.contribution){contribution=await fs.readFile(path.resolve(options.contribution),'utf8');if(Buffer.byteLength(contribution)>128*1024)throw new Error('主控提案超过128KB');}
  if(options.mode==='discuss'&&rounds>1&&!contribution.trim())throw new Error('两轮讨论需要 --contribution 主控初步提案文件，先写独立分析');
  const transport=options.transport||'cli';if(!['cli','host'].includes(transport)||transport==='host'&&(strategy!=='live'||agent!=='codex'||rounds!==1))throw new Error('host transport 仅用于 Codex live 单轮，宿主发送后用 resume 收取');
  const plan={mode:options.mode,topic:options.topic,project,agent,strategy,transport,session:session?{id:session.id,key:session.key,title:session.title,topic:session.topic,project:session.project,model:session.model,effort:session.effort}:null,requested:strategy==='live'?{model:'inherited',effort:'not-applicable',relayModel:agent==='claude'?config.agents.claude.model:null}:config.agents[agent],rounds,timeout,expectedCalls,sources,files,context,contributionFile:options.contribution||null};
  if(options.dryRun)return {dryRun:true,plan};
  const run=await createRun({...plan,configuration:config,hostSession:options.hostSession||null});const release=await acquire(run);const control=controlSignal(run,signal);
  try{
    onProgress({runId:run.id,dir:run.dir,stage:'prepared',plan});await event(run,'prepared',{plan});
    const snap=await snapshot(project,run.dir,files,context);run.request.snapshotHash=snap.manifest.hash;await atomicJson(path.join(run.dir,'request.json'),run.request);
    if(contribution){await fs.mkdir(path.join(run.dir,'contributions'),{recursive:true});await fs.writeFile(path.join(run.dir,'contributions','host.md'),contribution,{flag:'wx',mode:0o600});await fs.writeFile(path.join(snap.root,'host-contribution.md'),contribution,{flag:'wx',mode:0o600});await event(run,'host-recorded',{hash:hash(contribution)});}
    const results=[];let workerSession=null;
    for(let round=1;round<=rounds;round++){
      const deadline=Date.now()+timeout*1000;
      const requestId=uuid();const prompt=buildPrompt({requestId,mode:options.mode,topic:options.topic,snapshot:snap,contribution:round>1?path.join(snap.root,'host-contribution.md'):null,round,live:strategy==='live'});
      await atomicJson(path.join(run.dir,`request-${round}.json`),{requestId,prompt,snapshotHash:snap.manifest.hash},{exclusive:true});
      await saveState(run,{status:'running',stage:`round-${round}`,round});onProgress({runId:run.id,stage:`round-${round}`,agent,sessionTitle:session?.title,model:strategy==='live'?session?.model:config.agents[agent].model});
      let result;
      if(strategy==='live'){
        const offset=(await fs.stat(session.transcriptPath)).size;
        await saveState(run,{pending:{session,requestId,snapshotHash:snap.manifest.hash,offset,round},calls:run.state.calls+(agent==='claude'?2:1)});
        if(transport==='host'){await saveState(run,{status:'awaiting-user',stage:'host-dispatch-required'});await event(run,'host-dispatch-required',{sessionId:session.id,requestId});return {runId:run.id,dir:run.dir,dispatch:{agent,sessionId:session.id,title:session.title,message:prompt,requestId},next:'由宿主原生会话消息工具发送一次，再 duo resume <runId> 收取；不要对同一请求同时使用 queue。'};}
        await sendLive({config,agent,session,run,prompt,signal:control.signal,round,timeout});
        result=await waitLive({session,run,requestId,snapshot:snap,signal:control.signal,timeout:Math.max(0,(deadline-Date.now())/1000),offset,round});
      }else{
        const invocationStrategy=round>1&&workerSession?'resume':strategy;
        await saveState(run,{calls:run.state.calls+1});
        result=await runWorker({config,agent,strategy:invocationStrategy,session:round>1&&workerSession?{id:workerSession}:session,run,prompt,requestId,snapshot:snap,signal:control.signal,round,timeout});
        workerSession=result.sessionId||workerSession;
      }
      await saveRound(run,round,result);results.push(result.peer);await saveState(run,{pending:null,workerSession});
    }
    const result=output(run,results);await publish(run,result);onProgress({runId:run.id,stage:'completed',dir:run.dir});return {runId:run.id,dir:run.dir,result};
  }catch(e){if(e.code==='NOT_SENT'||['ENOENT','E2BIG'].includes(e.code))run.state.pending=null;const status=strategy==='live'&&run.state.pending?'delivery_unknown':control.signal.aborted?'cancelled':e.code==='CONFIG_MISMATCH'?'awaiting-user':'failed';await event(run,'error',{message:e.message,code:e.code||null});await saveState(run,{status,stage:status,error:e.message,cancelRequested:control.signal.aborted});e.runId=run.id;e.runDir=run.dir;throw e;
  }finally{control.close();await release();}
}
export async function resumeRun(selector,{timeout=600,signal,onProgress=()=>{}}={}){
  const run=await findRun(selector);run.sequence=run.state.sequence||0;
  if(run.state.status==='completed')return {runId:run.id,dir:run.dir,result:await jsonRead(path.join(run.dir,'result.json'))};
  if(run.state.status==='running'&&processAlive(run.state.ownerPid))throw new Error('该运行仍有主控进程，使用 status 或 cancel');
  if(run.request.strategy!=='live'||!run.state.pending)throw new Error('此运行没有待回收 live 结果；不会自动重试模型调用，请新建明确的运行');
  const drift=await verifySnapshot(run);if(drift.length)throw new Error(`代码已变化：${drift.join(', ')}。保留旧运行，请针对新快照另建任务。`);
  const release=await acquire(run);await fs.rm(path.join(run.dir,'cancel.request'),{force:true});const control=controlSignal(run,signal);
  try{
    run.state=await jsonRead(path.join(run.dir,'state.json'));run.sequence=run.state.sequence||0;
    if(run.state.status==='completed')return {runId:run.id,dir:run.dir,result:await jsonRead(path.join(run.dir,'result.json'))};
    if(!run.state.pending)throw new Error('运行状态已变化，没有待回收请求');
    const p=run.state.pending,snap={root:path.join(run.dir,'inputs'),manifest:await jsonRead(path.join(run.dir,'inputs','manifest.json'))};
    await saveState(run,{status:'running',ownerPid:process.pid,stage:'recovering-result'});onProgress({runId:run.id,stage:'recovering-result'});
    const result=await waitLive({session:p.session,run,requestId:p.requestId,snapshot:snap,signal:control.signal,timeout:Number(timeout),offset:p.offset,round:p.round});
    await saveRound(run,p.round,result);await saveState(run,{pending:null});
    const rounds=[];for(let i=1;i<=p.round;i++)rounds.push((await jsonRead(path.join(run.dir,'contributions',`peer-${i}.json`))).peer);
    if(p.round<run.request.rounds){await saveState(run,{status:'awaiting-user',stage:'recovered-partial',error:'已回收结果；未自动发送后续轮次。请报告结果后明确发起下一轮。'});return {runId:run.id,dir:run.dir,recovered:rounds,remainingRounds:run.request.rounds-p.round};}
    const final=output(run,rounds);await publish(run,final);return {runId:run.id,dir:run.dir,result:final};
  }catch(e){await saveState(run,{status:'delivery_unknown',cancelRequested:control.signal.aborted,error:e.message});e.runId=run.id;e.runDir=run.dir;throw e;}finally{control.close();await release();}
}
export async function cancelRun(selector){const run=await findRun(selector);if(run.state.status==='completed')return {runId:run.id,status:'completed',message:'已完成，不需要取消'};await fs.writeFile(path.join(run.dir,'cancel.request'),new Date().toISOString());return {runId:run.id,status:'cancel-requested',message:run.request.strategy==='live'?'停止本地等待；已发消息不能撤回，不终止用户会话':'等待工具拥有的进程停止'};}
export async function recordContribution(selector,file){const run=await findRun(selector);if(run.state.status==='running')throw new Error('运行时不可外部改写贡献，请在启动前提供 --contribution');const text=await fs.readFile(file,'utf8');const id=uuid();await atomicJson(path.join(run.dir,'contributions',`host-${id}.json`),{text,hash:hash(text),time:new Date().toISOString()},{exclusive:true});return {runId:run.id,hash:hash(text)};}
export async function reportRun(selector){
  const run=await findRun(selector);const complete=await jsonRead(path.join(run.dir,'result.json'),null);if(complete)return {runId:run.id,dir:run.dir,result:complete};
  const contributions=[];for(let i=1;i<=run.request.rounds;i++){const peer=await jsonRead(path.join(run.dir,'contributions',`peer-${i}.json`),null);const mismatch=await jsonRead(path.join(run.dir,`configuration-mismatch-${i}.json`),null);if(peer)contributions.push(peer);else if(mismatch)contributions.push({...mismatch,requiresConfigurationDecision:true});}
  return {runId:run.id,dir:run.dir,state:run.state.status,partial:true,error:run.state.error||null,contributions,message:contributions.length?'已保留部分结果，未将完整协作标为完成。':'尚未收到有效结果'};
}

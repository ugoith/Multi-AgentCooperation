import fs from 'node:fs/promises';
import path from 'node:path';
import { execute } from './process.mjs';
import { peerSchema, parsePeer, validatePeer } from './protocol.mjs';
import { jsonRead, normalizeModel, sleep, atomicJson } from './common.mjs';
import { readAssistantEntries } from './sessions.mjs';
import { event, saveState } from './runs.mjs';
import { fileURLToPath } from 'node:url';

export function cliEnv(config,agent){return {DUO_WORKER:'1',...(agent==='claude'?{CLAUDE_CONFIG_DIR:config.agents.claude.configHome}:{CODEX_HOME:config.agents.codex.configHome})};}
function jsonEvents(raw){const events=[];for(const line of raw.split('\n')){try{events.push(JSON.parse(line));}catch{}}return events;}
async function capture(run,label,fn){
  await fs.mkdir(path.join(run.dir,'raw'),{recursive:true});
  let result;try{result=await fn();}catch(e){await fs.writeFile(path.join(run.dir,'raw',`${label}.stdout.txt`),e.stdout||'');await fs.writeFile(path.join(run.dir,'raw',`${label}.stderr.txt`),e.stderr||e.message);throw e;}
  await fs.writeFile(path.join(run.dir,'raw',`${label}.stdout.txt`),result.stdout,{mode:0o600});await fs.writeFile(path.join(run.dir,'raw',`${label}.stderr.txt`),result.stderr,{mode:0o600});
  if(result.code!==0){const e=new Error(`CLI 退出码 ${result.code}；查看 raw/${label}.stderr.txt`);e.code='CLI_FAILED';throw e;}return result;
}
export async function runWorker({config,agent,strategy,session,run,prompt,requestId,snapshot,signal,round,timeout}){
  const a=config.agents[agent];const args=[];
  if(agent==='claude'){
    args.push('-p','--model',a.model,'--effort',a.effort,'--permission-mode','plan','--restricted','--tools','Read,Glob,Grep','--allowedTools','Read,Glob,Grep','--strict-mcp-config','--settings','{"disableAllHooks":true}','--output-format','stream-json','--verbose','--json-schema',JSON.stringify(peerSchema));
    if(strategy==='fork')args.push('--resume',session.id,'--fork-session');else if(strategy==='resume')args.push('--resume',session.id);else args.push('--name',`duo:${run.id}:round${round}`);
  }else{
    const schemaFile=path.join(run.dir,'peer-schema.json');await atomicJson(schemaFile,peerSchema);
    // Disable user-defined MCP servers for the read-only worker; each configured server is explicitly disabled.
    args.push('-m',a.model,'-c',`model_reasoning_effort=${JSON.stringify(a.effort)}`,'-c','approval_policy="never"','-c','sandbox_mode="read-only"','-c','features.multi_agent=false');
    try{const cfg=await fs.readFile(path.join(a.configHome,'config.toml'),'utf8');for(const m of cfg.matchAll(/^\[mcp_servers\.([A-Za-z0-9_-]+|"[^"\r\n]+")\]\s*$/gm))args.push('-c',`mcp_servers.${m[1]}.enabled=false`);}catch{}
    args.push('exec');if(strategy==='fork')args.push('fork',session.id);else if(strategy==='resume')args.push('resume',session.id);
    args.push('--json','--output-schema',schemaFile,'--skip-git-repo-check','-');
  }
  if(agent==='codex'){
    // Stdin carries a bounded copy of frozen inputs when shell reads are unavailable.
    let inline='\n\n【冻结文本材料，来源均为本run inputs】\n'+JSON.stringify(snapshot.manifest),budget=180000;
    for(const file of ['changes.diff',...snapshot.manifest.files.map(f=>path.join('source',f.path)),...snapshot.manifest.rules.map(r=>r.copy)]){try{const text=await fs.readFile(path.join(snapshot.root,file),'utf8');if(Buffer.byteLength(text)>budget){inline+=`\n未内联 ${file}：超过材料预算，请在 limitations 报告未覆盖。`;continue;}inline+=`\n\n--- ${file} ---\n${text}`;budget-=Buffer.byteLength(text);}catch{}}
    prompt+=inline;
  }
  await event(run,'worker-start',{agent,strategy,requestedModel:a.model,requestedEffort:a.effort,round});
  const output=await capture(run,`round-${round}`,()=>execute(a.executable,[...(a.prefixArgs||[]),...args],{cwd:snapshot.root,env:cliEnv(config,agent),input:prompt,timeout:timeout*1000,signal}));
  const events=jsonEvents(output.stdout);let peer=null,sessionId=null,observedModel=null,observedEffort=null,usage=null;let allText='';
  for(const e of events){
    sessionId=e.session_id||e.thread_id||sessionId;
    if(e.type==='system'&&e.subtype==='init'){observedModel=e.model||observedModel;observedEffort=e.effort||observedEffort;}
    if(e.type==='assistant'){observedModel=e.message?.model||observedModel;allText+= (e.message?.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n')+'\n';}
    if(e.type==='item.completed'&&e.item?.type==='agent_message')allText+=e.item.text+'\n';
    if(e.type==='result'){if(e.is_error)throw new Error(`Claude 调用失败：${e.subtype}`);usage=e.usage||usage;allText+=e.result||'';if(e.structured_output)peer=validatePeer(e.structured_output,requestId,snapshot.manifest.hash);if(e.modelUsage){const observed=Object.keys(e.modelUsage);if(observed.length===1)observedModel=observed[0];}}
    if(e.type==='turn.failed'||e.type==='error')throw new Error(`Codex 调用失败：${e.error?.message||e.message||e.type}`);
    if(e.type==='turn.completed')usage=e.usage||usage;
  }
  if(!peer){try{peer=parsePeer(allText,requestId,snapshot.manifest.hash);}catch{}}
  if(!peer){const tail=allText.trim();try{peer=validatePeer(JSON.parse(tail),requestId,snapshot.manifest.hash);}catch{throw new Error('CLI 已结束但没有有效关联结果；查看原始输出');}}
  const configuration={requested:{model:a.model,effort:a.effort},observed:{model:observedModel,effort:observedEffort},source:'CLI-events',modelStatus:observedModel?'observed':'unknown',effortStatus:observedEffort?'observed':'unknown'};
  if(observedModel&&normalizeModel(observedModel)!==normalizeModel(a.model)){await atomicJson(path.join(run.dir,`configuration-mismatch-${round}.json`),{peer,sessionId,configuration,usage},{exclusive:true});const e=new Error(`实际模型 ${observedModel} 与请求 ${a.model} 不一致；有效对方结果已保留`);e.code='CONFIG_MISMATCH';throw e;}
  if(observedEffort&&observedEffort!==a.effort){await atomicJson(path.join(run.dir,`configuration-mismatch-${round}.json`),{peer,sessionId,configuration,usage},{exclusive:true});const e=new Error(`实际 effort ${observedEffort} 与请求 ${a.effort} 不一致；有效对方结果已保留`);e.code='CONFIG_MISMATCH';throw e;}
  return {peer,sessionId,configuration,usage};
}

export async function sendLive({config,agent,session,run,prompt,signal,round,timeout}){
  await event(run,'live-dispatch-start',{agent,sessionId:session.id,title:session.title,round});
  if(agent==='codex'){
    if(prompt.length>20000){const e=new Error('live 消息超过安全长度，请缩短议题或使用上下文文件');e.code='NOT_SENT';throw e;}
    const result=await capture(run,`dispatch-${round}`,()=>execute(config.agents.codex.executable,[...(config.agents.codex.prefixArgs||[]),'queue','--thread',session.id,'--message',prompt,'--resume'],{cwd:session.project||run.request.project,env:cliEnv(config,'codex'),timeout:Math.min(timeout*1000,45000),signal}));
    await event(run,'live-queued',{agent,pid:result.pid,delivery:'queued-not-completed'});
    return {relayCalls:0};
  }
  // Public Claude tools do the authenticated send; credentials never leave the wrapper.
  if(!session.peerAddress){const e=new Error('Claude 活跃会话缺少可核对的消息地址；刷新会话列表');e.code='NOT_SENT';throw e;}
  const policyFile=path.join(run.dir,`relay-policy-${round}.json`);
  await atomicJson(policyFile,{address:session.peerAddress,prompt,requestId:run.state.pending.requestId},{exclusive:true});
  const guardFile=fileURLToPath(new URL('./relay-guard.mjs',import.meta.url));
  for(const p of [process.execPath,guardFile,policyFile])if(/["\r\n%]/.test(p)){const e=new Error('消息保护器路径包含不可表示字符');e.code='NOT_SENT';throw e;}
  const settingsFile=path.join(run.dir,`relay-settings-${round}.json`);
  const guardCommand=`"${process.execPath}" "${guardFile}" "${policyFile}"`;
  await atomicJson(settingsFile,{hooks:{PreToolUse:[{matcher:'SendMessage',hooks:[{type:'command',command:guardCommand,timeout:10}]}]}},{exclusive:true});
  const relayPrompt=`你仅负责转发人类用户授权的duo协作请求，不分析、不写代码、不委派。\n目标是用户选择的 ${JSON.stringify(session.title)}，内部ID=${session.id}，项目=${session.project}。\n只使用SendMessage，to 必须原样使用正式地址 ${session.peerAddress}，message 必须完全等于下方原文。禁止使用标题或别名替代地址，禁止改写消息；前置保护器会确定性核对。发送一次即停止，不等待结果，不改变权限。\n返回JSON对象 {"sent":true/false,"delivery":"queued|held|refused|unknown","reason":"说明"}，只有SendMessage实际成功才能sent=true。\n需要发送的原文：\n${prompt}`;
  const a=config.agents.claude;
  const result=await capture(run,`dispatch-${round}`,()=>execute(a.executable,[...(a.prefixArgs||[]),'-p','--model',a.model,'--effort',config.defaults.bridgeEffort||'low','--tools','SendMessage','--allowedTools','SendMessage','--strict-mcp-config','--settings',settingsFile,'--no-session-persistence','--output-format','stream-json','--verbose'],{cwd:run.dir,env:cliEnv(config,'claude'),input:relayPrompt,timeout:timeout*1000,signal}));
  const events=jsonEvents(result.stdout);let calls=0,sendToolId=null,sendSucceeded=false,final=null,usage=null;
  for(const e of events){if(e.type==='assistant')for(const b of e.message?.content||[]){if(b.type==='tool_use'&&b.name==='SendMessage'){sendToolId=b.id;calls++;}}if(e.type==='user')for(const b of e.message?.content||[]){if(b.type==='tool_result'&&b.tool_use_id===sendToolId&&!b.is_error)sendSucceeded=true;}if(e.type==='result'){usage=e.usage;if(e.is_error)throw new Error(`Claude桥接失败：${e.subtype}`);try{final=JSON.parse(e.result.replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,''));}catch{final={sent:sendSucceeded,delivery:'unknown',reason:e.result};}}}
  await event(run,'live-relay-result',{sent:sendSucceeded,sendCalls:calls,delivery:final?.delivery||'unknown',usage});
  let guarded=false;try{guarded=!!(await jsonRead(policyFile+'.sent')).requestId;}catch{}
  if(!sendSucceeded||calls!==1||!guarded||final?.sent===false)throw new Error(`未能确认经保护器核对的唯一投递：${final?.reason||'无SendMessage成功证据'}`);
  return {relayCalls:1,delivery:final?.delivery||'unknown',usage};
}

export async function waitLive({session,run,requestId,snapshot,signal,timeout,offset,round}){
  const start=Date.now();let cursor=offset,buffer='';
  await saveState(run,{stage:'awaiting-peer',pending:{session,requestId,snapshotHash:snapshot.manifest.hash,offset,round}});
  while(Date.now()-start<timeout*1000){
    const read=await readAssistantEntries(session,{offset:cursor});cursor=read.offset;
    for(const e of read.entries){buffer+=e.text+'\n';if(buffer.length>2*1024*1024)buffer=buffer.slice(-1024*1024);let peer;try{peer=parsePeer(buffer,requestId,snapshot.manifest.hash);}catch(error){await event(run,'live-result-invalid',{error:error.message,offset:e.offset});continue;}if(peer){
      await fs.mkdir(path.join(run.dir,'raw'),{recursive:true});await fs.writeFile(path.join(run.dir,'raw',`live-round-${round}.txt`),buffer,{mode:0o600});
      await event(run,'live-result-valid',{sessionId:session.id,requestId,round,transcriptSource:'read-only-local-compatibility'});
      return {peer,sessionId:session.id,configuration:{requested:{model:null,effort:null},observed:{model:e.model||session.model||null,effort:session.effort||null},source:'existing-session',modelStatus:'inherited',effortStatus:'not-applicable'},usage:null};
    }}
    await sleep(500,signal);
  }
  const error=new Error('live 请求已发出，但在期限内未收到关联结果；交付未知，不自动重发');error.code='DELIVERY_UNKNOWN';throw error;
}

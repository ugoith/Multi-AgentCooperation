import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execute } from './process.mjs';
import { canonicalPath, jsonRead } from './common.mjs';

const exists = async p => {try{await fs.access(p);return true;}catch{return false;}};
const shortKey=(agent,id)=>`${agent}-${createHash('sha256').update(id).digest('hex').slice(0,12)}`;
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
async function filesUnder(dir,depth=0){if(depth>6)return [];let entries;try{entries=await fs.readdir(dir,{withFileTypes:true});}catch{return [];}const out=[];for(const e of entries){if(e.isSymbolicLink())continue;const p=path.join(dir,e.name);if(e.isDirectory())out.push(...await filesUnder(p,depth+1));else if(e.isFile()&&e.name.endsWith('.jsonl'))out.push(p);}return out;}
function textContent(content){if(typeof content==='string')return content;return (content||[]).filter(b=>['text','output_text','input_text'].includes(b.type)).map(b=>b.text||'').join('\n');}
function parseLines(text){return text.split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});}
async function sample(file){const fd=await fs.open(file,'r');try{const stat=await fd.stat(),n=Math.min(stat.size,65536);const head=Buffer.alloc(n),tail=Buffer.alloc(Math.min(stat.size,262144));await fd.read(head,0,head.length,0);const start=Math.max(0,stat.size-tail.length);await fd.read(tail,0,tail.length,start);const tailText=tail.toString('utf8');return {events:[...parseLines(head.toString('utf8')),...parseLines(start?tailText.slice(tailText.indexOf('\n')+1):tailText)],stat};}finally{await fd.close();}}
function metadata(events,agent){const m={};for(const e of events){
  if(agent==='claude'){
    if(e.sessionId)m.id=e.sessionId;if(e.cwd)m.project=e.cwd;
    if(e.type==='custom-title')m.title=e.customTitle||e.title;
    if(e.type==='summary'&&e.summary&&!m.topic)m.topic=e.summary;
    if(e.type==='user'&&!m.topic){const t=textContent(e.message?.content);if(t&&!t.startsWith('<')&&!t.startsWith('Another Claude session'))m.topic=t.slice(0,120);}
    if(e.type==='assistant'&&e.message?.model)m.model=e.message.model;
  }else{
    const p=e.payload||{};if(e.type==='session_meta'){m.id=p.id||p.session_id;m.project=p.cwd;m.source=typeof p.source==='string'?p.source:'codex';}
    if(e.type==='turn_context'){if(p.model)m.model=p.model;if(p.effort||p.reasoning_effort)m.effort=p.effort||p.reasoning_effort;}
    if(!m.topic&&e.type==='event_msg'&&p.type==='user_message'&&p.message)m.topic=p.message.slice(0,120);
    if(!m.topic&&e.type==='response_item'&&p.role==='user'){const t=textContent(p.content);if(t&&!t.startsWith('<'))m.topic=t.slice(0,120);}
  }
  if(e.timestamp)m.updatedAt=e.timestamp;
}return m;}

export async function listSessions(config,{agent,query,project,active=false,limit=30}={}){
  const agents=agent?[agent]:['claude','codex'];if(agents.some(a=>!['claude','codex'].includes(a)))throw new Error('agent 必须是 claude/codex');
  const warnings=[],sessions=[];
  for(const a of agents){const settings=config.agents[a],root=settings.configHome,map=new Map();
    const files=a==='claude'?await filesUnder(path.join(root,'projects')):[...await filesUnder(path.join(root,'sessions')),...await filesUnder(path.join(root,'archived_sessions'))];
    for(const file of files){if(a==='claude'&&path.basename(file).startsWith('agent-'))continue;try{const {events,stat}=await sample(file);const meta=metadata(events,a),id=meta.id||path.basename(file).match(/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/)?.[1];if(!id)continue;const old=map.get(id);if(old&&old._mtime>=stat.mtimeMs)continue;map.set(id,{id,key:shortKey(a,id),agent:a,title:meta.title||null,topic:meta.topic||null,project:meta.project||null,status:'unknown',active:false,updatedAt:meta.updatedAt||stat.mtime.toISOString(),model:meta.model||null,effort:meta.effort||null,source:meta.source||'local-transcript-compatibility',transcriptPath:file,_mtime:stat.mtimeMs});}catch(e){warnings.push(`跳过不可读会话 ${path.basename(file)}：${e.message}`);}}
    if(a==='claude'){
      let live=[];
      try{const dirs=await fs.readdir(path.join(root,'sessions'));for(const file of dirs.filter(n=>n.endsWith('.json'))){const r=await jsonRead(path.join(root,'sessions',file),{});if(r.sessionId&&r.pid&&alive(r.pid))live.push(r);}}catch{}
      if(settings.executable){try{const output=await execute(settings.executable,[...(settings.prefixArgs||[]),'agents','--json'],{env:{CLAUDE_CONFIG_DIR:root},timeout:15000});if(output.code===0){const listed=JSON.parse(output.stdout);for(const r of listed){if(r.sessionId){const existing=live.find(x=>x.sessionId===r.sessionId);if(existing)Object.assign(existing,r);else live.push(r);}}}else warnings.push('Claude 活跃列表不可用，使用只读本地注册信息');}catch(e){warnings.push(`Claude 活跃列表不可用：${e.message}`);}}
      for(const r of live){const old=map.get(r.sessionId)||{id:r.sessionId,key:shortKey(a,r.sessionId),agent:a,topic:null,model:null,effort:null,transcriptPath:null};Object.assign(old,{title:r.name||old.title,project:r.cwd||old.project,status:r.status||'unknown',active:true,source:r.entrypoint||r.kind||'live-registry',updatedAt:r.updatedAt?new Date(r.updatedAt).toISOString():old.updatedAt});if(r.messagingSocketPath)old.peerAddress=`uds:${r.messagingSocketPath}`;map.set(r.sessionId,old);}
    }else{
      const index=path.join(root,'session_index.jsonl');if(await exists(index)){try{for(const e of parseLines(await fs.readFile(index,'utf8'))){const old=map.get(e.id);if(old){old.title=e.thread_name||old.title;old.updatedAt=e.updated_at||old.updatedAt;}}}catch(e){warnings.push(`Codex 会话标题索引不可读：${e.message}`);}}
      warnings.push('Codex 列表使用只读历史适配；实时忙闲状态未确认，queue 成功不代表会话正在处理');
    }
    sessions.push(...map.values());
  }
  const filtered=sessions.filter(s=>(!active||s.active)&&(!project||s.project&&canonicalPath(s.project)===canonicalPath(project))&&(!query||`${s.title||''} ${s.topic||''}`.toLowerCase().includes(query.toLowerCase()))).sort((a,b)=>new Date(b.updatedAt||0)-new Date(a.updatedAt||0));
  const keyCount=new Map();for(const s of filtered)keyCount.set(s.key,(keyCount.get(s.key)||0)+1);for(const s of filtered){if(keyCount.get(s.key)>1)s.key=`${s.agent}-${s.id}`;delete s._mtime;}
  return {sessions:filtered.slice(0,Math.max(1,Math.min(limit,500))),warnings:[...new Set(warnings)]};
}
export async function resolveSession(config,agent,selector,options={}){const {sessions}=await listSessions(config,{agent,...options,limit:500});const exact=sessions.filter(s=>s.id===selector||s.key===selector);if(exact.length===1)return exact[0];const name=sessions.filter(s=>s.title?.toLowerCase()===selector.toLowerCase());if(name.length===1)return name[0];const matches=name.length?name:sessions.filter(s=>`${s.title||''} ${s.topic||''}`.toLowerCase().includes(selector.toLowerCase()));if(matches.length!==1)throw new Error(matches.length?`会话匹配不唯一：${matches.map(s=>`${s.title||'未命名'} [${s.key}] ${s.project||''}`).join('; ')}`:`未找到会话 ${selector}；先运行 duo sessions`);return matches[0];}

export async function readAssistantEntries(session,{offset=0}={}){
  if(!session.transcriptPath)throw new Error('会话缺少 transcriptPath');const fd=await fs.open(session.transcriptPath,'r');
  try{const stat=await fd.stat();if(offset>stat.size)throw new Error('会话记录被截断，不能安全关联迟到结果');const length=Math.min(stat.size-offset,4*1024*1024);if(!length)return {entries:[],offset};const bytes=Buffer.alloc(length);await fd.read(bytes,0,length,offset);const last=bytes.lastIndexOf(10);if(last<0)return {entries:[],offset};const complete=bytes.subarray(0,last+1);const entries=[];let position=offset;for(const line of complete.toString('utf8').split('\n').slice(0,-1)){position+=Buffer.byteLength(line)+1;if(!line)continue;let e;try{e=JSON.parse(line);}catch{continue;}if(e.isSidechain||e.parent_tool_use_id)continue;let text=null,model=null;if(e.type==='assistant'){text=textContent(e.message?.content);model=e.message?.model||null;}else if(e.type==='response_item'&&e.payload?.role==='assistant'&&e.payload?.type==='message'&&e.payload.channel!=='analysis'){text=textContent(e.payload.content);}else if(e.type==='event_msg'&&e.payload?.type==='agent_message'){text=e.payload.message;}if(text)entries.push({text,timestamp:e.timestamp||null,model,offset:position});}return {entries,offset:offset+complete.length};}finally{await fd.close();}
}

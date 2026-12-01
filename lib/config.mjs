import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { jsonRead, duoHome, atomicJson } from './common.mjs';

const home = os.homedir();
const defaults = {
  agents: {
    claude: { executable: 'tclaude', configHome: path.join(home,'.tclaude'), model: null, effort: 'high' },
    codex: { executable: 'tcodex', configHome: path.join(home,'.tcodex'), model: null, effort: 'high' }
  },
  defaults: { rounds: 2, timeout: 600, maxExternalCalls: 4, language: 'zh-CN', bridgeEffort: 'low' },
  runtime: {},
};
function merge(base, extra, sources, source, prefix='') {
  for (const [key,value] of Object.entries(extra || {})) {
    if (['__proto__','constructor','prototype'].includes(key)) throw new Error('配置包含非法键');
    const field = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) { base[key] ??= {}; merge(base[key],value,sources,source,field); }
    else { base[key] = value; sources[field] = source; }
  }
  return base;
}
export async function loadConfig(project = process.cwd(), overrides = {}) {
  const sources={}; const config=merge({},defaults,sources,'default');
  const userPath=path.join(duoHome(),'config.json'), projectPath=path.join(path.resolve(project),'.duo.json');
  merge(config,await jsonRead(userPath,{}),sources,userPath);
  merge(config,await jsonRead(projectPath,{}),sources,projectPath);
  merge(config,overrides,sources,'run');
  for (const agent of ['claude','codex']) {
    const a=config.agents[agent];
    a.configHome=path.resolve(a.configHome);
    if (!a.model) {
      try { if(agent==='claude') a.model=(await jsonRead(path.join(a.configHome,'settings.json'),{})).model;
        else a.model=(await fs.readFile(path.join(a.configHome,'config.toml'),'utf8')).match(/^model\s*=\s*"([^"]+)"/m)?.[1];
        if(a.model) sources[`agents.${agent}.model`]='CLI配置';
      }catch{}
    }
  }
  return {config,sources,userPath,projectPath};
}
export async function models(config,agent) {
  if(agent==='codex') {
    const cache=await jsonRead(path.join(config.agents.codex.configHome,'models_cache.json'),{models:[]});
    return (cache.models || []).map(m=>({id:m.slug,name:m.display_name || m.slug,efforts:(m.supported_reasoning_levels||[]).map(e=>e.effort),source:'local-model-cache',availability:'unverified'}));
  }
  return [{id:config.agents.claude.model,efforts:['low','medium','high','xhigh','max'],source:'CLI-supported-levels',availability:'unverified',modelEffortSupport:'unknown'}];
}
export async function validateAgent(config,agent) {
  if(!['claude','codex'].includes(agent)) throw new Error('agent 必须是 claude 或 codex');
  const a=config.agents[agent];
  if(!a.executable || !a.model) throw new Error(`${agent} 未配置模型或可执行路径，请运行 duo config set`);
  if(!['none','low','medium','high','xhigh','max','ultra'].includes(a.effort)) throw new Error(`非法思考深度：${a.effort}`);
  const entries=await models(config,agent); const known=entries.find(m=>m.id===a.model);
  if(known?.efforts?.length && !known.efforts.includes(a.effort)) throw new Error(`${a.model} 已知支持 ${known.efforts.join('/')}，不支持 ${a.effort}`);
  if(agent==='claude' && !entries[0].efforts.includes(a.effort)) throw new Error(`Claude CLI 不支持 ${a.effort}`);
  return {model:a.model,effort:a.effort,support:agent==='claude' || !known ? 'unverified' : 'local-cache'};
}
export async function setAgent(project,agent,patch,{projectScope=false}={}) {
  if(!['claude','codex'].includes(agent)) throw new Error('agent 必须是 claude 或 codex');
  const file=projectScope?path.join(project,'.duo.json'):path.join(duoHome(),'config.json');
  const data=await jsonRead(file,{}); data.agents ??={}; data.agents[agent]={...data.agents[agent],...patch};
  const {config}=await loadConfig(project,{agents:{[agent]:data.agents[agent]}}); await validateAgent(config,agent);
  await atomicJson(file,data); return {file,agent,settings:data.agents[agent]};
}

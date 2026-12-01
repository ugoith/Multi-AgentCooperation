import fs from 'node:fs/promises';
import path from 'node:path';
import { hash, inside, atomicJson } from './common.mjs';
import { execute } from './process.mjs';

export async function snapshot(project,dir,files=[],context=[]) {
  project=await fs.realpath(path.resolve(project));const root=path.join(dir,'inputs');await fs.mkdir(root,{recursive:true});
  const all=[...new Set([...files,...context])];const manifest={project,head:null,files:[],binary:[],missing:[],rules:[],scope:files};
  try {const head=await execute('git',['rev-parse','HEAD'],{cwd:project,timeout:10000});if(head.code===0)manifest.head=head.stdout.trim();}catch{}
  for(const file of all){
    const original=path.resolve(project,file);if(!inside(project,original))throw new Error(`范围越出项目：${file}`);
    const relative=path.relative(project,original).replaceAll('\\','/');
    let buf;try{const real=await fs.realpath(original);if(!inside(project,real))throw new Error(`符号链接越出项目：${file}`);const stat=await fs.stat(real);if(!stat.isFile()||stat.size>4*1024*1024)throw new Error(`文件非普通文件或超过4MB：${file}`);buf=await fs.readFile(real);}catch(e){if(e.code==='ENOENT'){manifest.missing.push(relative);continue;}throw e;}
    if(buf.includes(0)||/\.(uasset|umap|png|jpe?g|gif|zip|exe|dll)$/i.test(file)){manifest.binary.push({path:relative,hash:hash(buf)});continue;}
    const dest=path.join(root,'source',relative);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,buf,{mode:0o600});manifest.files.push({path:relative,hash:hash(buf),kind:files.includes(file)?'scope':'context'});
  }
  if(files.length){const diff=await execute('git',['diff','HEAD','--',...files],{cwd:project,timeout:15000}).catch(()=>({code:1,stdout:''}));if(diff.code===0){await fs.writeFile(path.join(root,'changes.diff'),diff.stdout,{mode:0o600});manifest.diffHash=hash(diff.stdout);manifest.diffStatus=diff.stdout?'available':'empty-review-full-files';}else manifest.diffStatus='unavailable-review-full-files';}
  // Keep actual project guidance, but never automatically copy author task records.
  for(const rule of ['AGENTS.md','.ai/project-rules.md','.ai/constitution.md']){const p=path.join(project,rule);try{const real=await fs.realpath(p);if(!inside(project,real))continue;const data=await fs.readFile(real);if(data.length>512*1024)continue;const name=rule.replaceAll('/','_');await fs.writeFile(path.join(root,name+'.txt'),data,{mode:0o600});manifest.rules.push({path:rule,copy:name+'.txt',hash:hash(data)});}catch{}}
  manifest.hash=hash(JSON.stringify(manifest));await atomicJson(path.join(root,'manifest.json'),manifest,{exclusive:true});return {root,manifest};
}
export async function verifySnapshot(run){const manifest=await import('./common.mjs').then(m=>m.jsonRead(path.join(run.dir,'inputs','manifest.json')));const drift=[];for(const f of [...manifest.files,...manifest.binary]){try{if(hash(await fs.readFile(path.join(manifest.project,f.path)))!==f.hash)drift.push(f.path);}catch{drift.push(f.path);}}return drift;}

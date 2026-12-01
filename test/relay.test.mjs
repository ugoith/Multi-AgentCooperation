import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { guardRelay } from '../lib/relay-guard.mjs';
import { validatePeer, buildPrompt } from '../lib/protocol.mjs';

test('relay guard rejects wrong target/content before any send and allows only once',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'duo-guard-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'policy.json');const policy={address:'uds:correct-address',prompt:'exact human authorized request',requestId:'req'};
  const decision=call=>guardRelay({tool_name:'SendMessage',tool_input:call},policy,file);
  assert.equal((await decision({to:'wrong',message:policy.prompt})).hookSpecificOutput.permissionDecision,'deny');
  assert.equal((await decision({to:policy.address,message:'rewritten'})).hookSpecificOutput.permissionDecision,'deny');
  assert.equal((await decision({to:policy.address,message:policy.prompt})).hookSpecificOutput.permissionDecision,'allow');
  assert.equal((await decision({to:policy.address,message:policy.prompt})).hookSpecificOutput.permissionDecision,'deny');
});
test('result prompt does not include a valid echo template',()=>{
  const prompt=buildPrompt({requestId:'req',mode:'review',topic:'review',snapshot:{root:'inputs',manifest:{hash:'hash'}},round:1});
  assert.equal(prompt.includes('"summary":"中文总结"'),false);
  assert.throws(()=>validatePeer({requestId:'req',snapshotHash:'hash',summary:'中文总结',recommendations:[],disagreements:[],limitations:[],readFiles:[],findings:[]},'req','hash'),/占位/);
});

// Claude PreToolUse guard: deterministic target/content check before sending.
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
export async function guardRelay(call,policy,policyFile){
  const input=call.tool_input||{};const to=input.to||input.recipient;
  let reason=null;
  if(call.tool_name!=='SendMessage')reason='通信桥只允许 SendMessage';
  else if(to!==policy.address)reason='实际收件地址与用户选择的会话不一致';
  else if((input.message||input.content)!==policy.prompt)reason='待发内容与本次请求不一致';
  if(!reason){try{await fs.writeFile(policyFile+'.sent',JSON.stringify({to,requestId:policy.requestId,time:new Date().toISOString()}),{flag:'wx',mode:0o600});}catch{reason='本请求只允许一次发送';}}
  return {hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:reason?'deny':'allow',permissionDecisionReason:reason||'收件地址与内容已核对'}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{let data='';for await(const chunk of process.stdin)data+=chunk;const policyFile=process.argv[2];const policy=JSON.parse(await fs.readFile(policyFile,'utf8'));console.log(JSON.stringify(await guardRelay(JSON.parse(data),policy,policyFile)));}
  catch{console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'通信保护核对失败'}}));}
}

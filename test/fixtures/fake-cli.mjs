import fs from 'node:fs/promises';
const args=process.argv.slice(2);
if(args.includes('--version')){console.log('fake-cli 1.0');process.exit(0);}
if(args.includes('agents')){console.log('[]');process.exit(0);}
if(args.includes('queue')){const prompt=args[args.indexOf('--message')+1];console.log('Queued');if(process.env.FAKE_TRANSCRIPT){const id=prompt.match(/requestId=([\w-]+)/)[1],snapshotHash=prompt.match(/快照 hash：([a-f0-9]+)/)[1];const result=make(id,snapshotHash);await new Promise(r=>setTimeout(r,100));await fs.appendFile(process.env.FAKE_TRANSCRIPT,JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:marker(result)}]}})+'\n');}process.exit(0);}
let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
const id=prompt.match(/requestId=([\w-]+)/)?.[1],snapshotHash=prompt.match(/快照 hash：([a-f0-9]+)/)?.[1];
if(!id||!snapshotHash){console.error('Missing request metadata');process.exit(2);}
if(process.env.FAKE_MODE==='timeout'){setInterval(()=>{},1000);await new Promise(()=>{});}
if(process.env.FAKE_MODE==='error'){console.error('provider refused');process.exit(7);}
const result=make(id,snapshotHash);const model=process.env.FAKE_MODE==='mismatch'?'wrong-model':(args[args.indexOf('--model')+1]||args[args.indexOf('-m')+1]);
if(args.includes('-p')){
 console.log(JSON.stringify({type:'system',subtype:'init',session_id:'fake-new-session',model}));
 console.log(JSON.stringify({type:'result',is_error:false,structured_output:result,usage:{input_tokens:10,output_tokens:5},result:marker(result)}));
}else{console.log(JSON.stringify({type:'thread.started',thread_id:'fake-new-session'}));console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:10,output_tokens:5}}));}
function make(requestId,snapshotHash){return {requestId,snapshotHash,summary:'真实夹具结果',recommendations:['明确验收'],disagreements:[],limitations:[],readFiles:['manifest.json'],findings:[]};}
function marker(r){return `DUO_RESULT_BEGIN ${r.requestId}\n${JSON.stringify(r)}\nDUO_RESULT_END ${r.requestId}`;}

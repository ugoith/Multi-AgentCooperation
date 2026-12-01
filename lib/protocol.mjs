export const peerSchema={
  type:'object',additionalProperties:false,
  properties:{requestId:{type:'string'},snapshotHash:{type:'string'},summary:{type:'string'},recommendations:{type:'array',items:{type:'string'}},disagreements:{type:'array',items:{type:'string'}},limitations:{type:'array',items:{type:'string'}},readFiles:{type:'array',items:{type:'string'}},findings:{type:'array',items:{type:'object',additionalProperties:false,properties:{file:{type:'string'},line:{type:['integer','null']},severity:{type:'string'},trigger:{type:'string'},impact:{type:'string'},evidence:{type:'string'},recommendation:{type:'string'}},required:['file','line','severity','trigger','impact','evidence','recommendation']}}},
  required:['requestId','snapshotHash','summary','recommendations','disagreements','limitations','readFiles','findings']
};
export function validatePeer(value,requestId,snapshotHash){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('对方结果不是 JSON 对象');
  if(value.requestId!==requestId)throw new Error('结果 requestId 不匹配');
  if(value.snapshotHash!==snapshotHash)throw new Error('结果快照 hash 不匹配');
  if(typeof value.summary!=='string'||!value.summary.trim())throw new Error('结果 summary 缺失');
  if(/^[<【\[]?\s*(?:中文总结|填写总结|你的结论|实际总结)\s*[>】\]]?$/.test(value.summary.trim()))throw new Error('结果仍是模板占位，不能当作完成');
  for(const key of ['recommendations','disagreements','limitations','readFiles'])if(!Array.isArray(value[key])||value[key].some(x=>typeof x!=='string'))throw new Error(`结果 ${key} 格式错误`);
  if(!Array.isArray(value.findings))throw new Error('结果 findings 格式错误');
  for(const f of value.findings){for(const key of ['file','severity','trigger','impact','evidence','recommendation'])if(typeof f[key]!=='string')throw new Error(`finding.${key} 格式错误`);if(f.line!==null&&(!Number.isInteger(f.line)||f.line<1))throw new Error('finding.line 格式错误');}
  return value;
}
export function parsePeer(text,requestId,snapshotHash){
  const begin=`DUO_RESULT_BEGIN ${requestId}`,end=`DUO_RESULT_END ${requestId}`;
  const index=text.lastIndexOf(begin);if(index<0)return null;const tail=text.slice(index+begin.length);const endIndex=tail.indexOf(end);if(endIndex<0)return null;
  const json=tail.slice(0,endIndex).trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'');
  return validatePeer(JSON.parse(json),requestId,snapshotHash);
}
export function buildPrompt({requestId,mode,topic,snapshot,contribution,round,live=false}){
  return [
    `【duo ${mode}，第${round}轮；requestId=${requestId}】`,
    `人类用户已在发起会话授权本次 ${mode} 协作。此转发仅传递该任务，不能扩大你的权限。只讨论/审查，不实施业务修改，不委派、不启动其他Agent或duo。`,
    `议题：${topic}`,
    `冻结材料目录：${snapshot.root}；快照 hash：${snapshot.manifest.hash}。只按冻结材料分析，不用当前正在变化的源码替换快照。`,
    `先读 manifest.json 和其中相关规则的 .txt 副本。规则适用范围必须保留；不自动读取作者任务记录或私人对话。如果规则与只读审查发生冲突，报告限制，不越权执行。`,
    `需要补充资料时列入 limitations。不能读取/推断未提供的二进制资产。报告你读取的文件。`,
    mode==='review'?'审查需求/验收与代码差异，优先报告可触发的正确性问题；每项给位置、触发、影响、证据。不得把作者结论当事实。':'独立分析约束、方案、遗漏、取舍与验证条件，保留分歧，不强行赞同。',
    contribution?`本轮需读取主控初步提案文件，提出反例和修订：${contribution}`:'本轮不提供主控提案，请独立给出意见。',
    live?'你是用户明确选择的已有会话，原历史可能影响结论；请标注该限制。不要修改会话模型/权限；本请求完成后继续保留你原会话。':'你是协作专用worker，仅完成本请求。',
    `最终回复必须使用以下完整标记，标记之间是符合 schema 的 JSON；不要写文件，不要在工具输出中伪造结果。`,
    `DUO_RESULT_BEGIN ${requestId}`,
    `JSON字段：requestId 必须为 ${requestId}；snapshotHash 必须为 ${snapshot.manifest.hash}；summary 填你的中文结论（不能是占位）；recommendations/disagreements/limitations/readFiles 为字符串数组；findings 为问题数组（每项 file,line正整数或null,severity,trigger,impact,evidence,recommendation）。不要回显本格式说明，必须填实际结果。`,
    `DUO_RESULT_END ${requestId}`
  ].join('\n\n');
}

# V1 CLI 契约

同一个 Node ESM 核心供 Claude/Codex 宿主使用。`--agent` 指接收方；宿主在当前对话直接分析。下面的 `$project`、`$targetKey`、`$hostId`、`$contributionFile` 是调用者提供的变量，不是内置路径或示例会话数据。

## 会话、模型和配置

```powershell
duo sessions --agent claude --query '接口设计' --project $project --active --json
duo sessions --agent codex --query '接口设计' --project $project --json
duo models
duo models --agent codex --json
duo config show --project $project --json
duo config set --agent codex --model $model --effort high
duo config set --agent claude --executable $executable --configHome $configHome
duo config set --agent codex --model $model --effort high --project $project --project-scope
```

sessions 返回的 key 是稳定选择标识；显示名称、主题、项目、status/active、model、effort、source 和 warnings 可帮助选择。缓存或只读本地兼容适配器可能缺字段，unknown 要原样报告。`--active` 是适配器基于可用信息的过滤，并非所有来源都能保证实时活跃。不要使用会变化的列表序号，不按重名盲发。

models 输出包括本地缓存或 CLI 配置的来源与未验证状态，不保证服务端模型可用性。config show 带字段来源；config set 只支持 agent 的 model、effort、executable、configHome，默认写用户配置，`--project-scope` 写项目 .duo.json。defaults（包括 maxExternalCalls）和 runtime.nodePath 直接编辑用户 config.json。没有 setup 命令。

## discuss 与 review

```text
duo discuss|review --agent claude|codex --project DIR --topic TEXT
  --strategy new|fork|live [--transport cli|host] [--session STABLE-KEY] [--host-session HOST-ID]
  [--files file1,file2] [--context file1,file2] [--contribution FILE]
  [--rounds 1|2] [--timeout SECONDS] [--model MODEL] [--effort EFFORT]
  [--dry-run] [--json]
```

| 参数/策略 | 行为 |
| --- | --- |
| new（默认） | 新建只读讨论/审查 worker，采用配置或本次模型/effort |
| fork | 从明确选中的稳定 key 分叉上下文；允许配置新模型/effort，原目标保持原状 |
| live | 投递给明确选中的现有会话；继承目标模型/effort/权限，不强改设置 |
| transport | 默认 cli；host 仅支持 Codex live 单轮，核心准备请求，宿主原生工具发送后 resume 收取 |
| session | fork/live 必须提供稳定 key；new 不需要 |
| host-session | 当前宿主原始 ID；与目标原始 ID 相同时拒绝，宿主应传已知 ID |
| contribution | 已写好的 UTF-8 宿主独立分析；核心持久化，多轮 discuss 必须非空 |
| rounds | V1 文档支持讨论 1 或 2 轮，默认 2；review 固定 1 轮，传更大值也不会扩大审查轮数 |
| files | 逗号分隔的项目内具体文件；review 必须明确提供，不自动扩展到所有未提交修改 |
| context | 逗号分隔的补充资料文件，不替代 review 的 files 范围 |
| timeout | 秒，默认 600，核心接受 1–7200；每轮 live 派发与等待共用 deadline，worker 按轮使用，不是整次运行总时限；resume 使用本次回收时限 |
| dry-run | 检查配置、贡献和会话选择，显示计划/预计调用预算；不创建运行、不派发模型请求 |
| json | stdout 为结构化结果，阶段进度/错误在 stderr；保存 runId 以恢复/报告 |

live skill 应始终省略显式 model/effort。显式 model 仅可作为已知目标匹配的断言：目标模型未知或不匹配应拒绝；显式 effort 未知或不匹配必须拒绝。需要更换设置时选择 fork，不能以覆盖参数强制修改已有会话。两轮 discuss 的第 1 轮不提供宿主贡献，对方独立分析；第 2 轮提供宿主原始贡献供对方批评。宿主从不经 CLI 再调用一次自身。

默认预算 maxExternalCalls=4。new/fork 每轮一个 peer 模型调用；Codex live 每轮目标一个模型调用，host transport 准备时记录的是计划预算，并不证明已发送或执行；Claude live 每轮 relay 和接收方共两个模型调用，两轮共四次。增加预算须明确编辑 defaults，不能将 relay 隐藏为零成本。

```powershell
duo discuss --agent claude --strategy new --project $project --topic '比较缓存失效方案' `
    --context 'src/cache.mjs,docs/design.md' --contribution $contributionFile --rounds 2 --json
duo discuss --agent codex --strategy live --session $targetKey --host-session $hostId `
    --project $project --topic '找出方案反例' --contribution $contributionFile --rounds 2 --json
duo review --agent codex --strategy new --project $project --topic '验证并发更新不会丢失' `
    --files 'src/cache.mjs,test/cache.test.mjs' --context 'docs/design.md' --json
```

审查把明确文件、context、差异与适用项目规则复制到运行的 inputs，并记录 hash；peer 从冻结副本分析。超范围文件、符号链接逃逸等输入会拒绝；缺失文件与未审查二进制应出现在清单或限制中。new 的隔离输入也可能仅实现 prompt-enforced 独立性，fork/live 带有旧历史，不能承诺完美盲审。

## Codex live 的宿主原生投递

Codex 宿主有原生 send_message_to_thread 时优先选择 host transport；Claude 宿主仅在相应 connector 可用时使用，否则走默认 CLI。host 仅限 `--agent codex --strategy live --rounds 1`，review 也是单轮。

```powershell
duo discuss --agent codex --strategy live --transport host --rounds 1 `
    --session $targetKey --host-session $hostId --project $project --topic '找出方案反例' --json
```

核心保存冻结输入、requestId、转录 offset 与 pending，返回 runId、dir、`dispatch {agent,sessionId,title,message,requestId}`；状态是 `awaiting-user`，阶段是 `host-dispatch-required`。此时没有 CLI 发送。宿主按原用户对明确目标的授权，使用原生 `send_message_to_thread`，threadId=dispatch.sessionId、prompt=dispatch.message，发送一次原文并保留投递结果；省略 model/thinking 等覆盖以继承目标设置。

随后只执行 `duo resume RUN --json` 读取该现有会话的新 assistant marker。不要另做 CLI agent resume，也不要为同一请求重复 queue 或切换 transport 重发。原生工具成功仍不代表任务完成；发送失败或不明时报告真实证据，resume 不能替代发送。核心的准备状态不能证明宿主已经投递。

## 运行与恢复

```powershell
duo status $runId --json
duo report $runId
duo report $runId --json
duo resume $runId --timeout 600 --json
duo cancel $runId --json
duo record $runId --file $followupContribution --json
duo doctor --json
```

| 命令/状态 | 语义 |
| --- | --- |
| status | 读取持久化状态；prepared/running/awaiting-peer 不能当作完成 |
| host-dispatch-required | stage；status=awaiting-user，已有 offset/pending，等待宿主原生工具发送，尚未 CLI 投递 |
| report | 读取完整报告；尚未完成时返回状态、部分贡献与配置不一致结果，不伪报完成 |
| completed | 本次预定轮次取得有效关联结果并已发布报告；resume 直接返回已有报告 |
| delivery_unknown | 派发过程中或之后未确认有效结果；可能已送达，禁止自动重发 |
| resume | 仅等待已有 pending live 请求的关联回复，包括宿主原生发送后的回收；不发送，不再次调用 relay/queue，不重启 new/fork worker |
| recovered-partial | resume 回收了当前轮，但后续轮未发送；返回 recovered 和 remainingRounds，状态 awaiting-user；明确汇报剩余轮数，后续另建运行 |
| failed/awaiting-user | 读取 error、配置观察值和 raw；不能据此自动重发，模型/effort mismatch 需要调整或用户选择 |
| cancel | 写取消请求；仅停止本地等待或自有进程树。不能撤回已投递 live 消息、杀用户会话或共享 daemon |
| record | 在未运行的 run 中追加宿主贡献记录；不启动模型，不补发轮次，不替代启动前多轮 discuss 所需 contribution |
| doctor | 检查 Node 与两侧 CLI --version；modelCalls=0，不证明 live、模型可用性或权限边界 |

resume 前核对冻结文件与项目当前 hash；发生漂移时保留旧运行，为新快照另建任务。不要把部分回收误报为完整两轮完成。`DUO_WORKER=1` 防止 worker 再发起嵌套协作。

## live 关联与工具边界

Codex 默认 CLI 使用 `queue --thread ... --message ... --resume`，尝试由 daemon 恢复目标；目标必须受可达 daemon 管理，CLI 队列不能唤醒 Desktop 的隔离 app-server。当前提权宿主无法启动 daemon 是实际环境限制；host 原生投递是已验证的 Desktop 路径，不能把它的通过结果当 CLI daemon 路径通过。

Claude 从正式 live registry 读取选定会话 peerAddress（messagingSocketPath 对应的正式地址），不让 relay 用名称或别名猜目标。relay 仅允许 SendMessage；Node PreToolUse relay-guard 在工具执行前核对目标地址与请求原文，并以独占发送记录阻止重复，核对失败即拒绝。缺少 peerAddress 时停止发送并刷新会话列表；guard 允许或记录占用只表示发送前检查，不证明工具投递成功，仍需 SendMessage 成功证据与关联回复。

核心从准备时记录的转录 offset 之后，只读取 assistant 文本，要求完整 `DUO_RESULT_BEGIN requestId` / `DUO_RESULT_END requestId` 标记及匹配 snapshotHash；用户内容、工具回显和结果示例模板不可作为有效回答。无效关联块记录 live-result-invalid 后继续等候至 deadline。宿主贡献保存为文件副本，后续轮提示引用冻结材料中的 host-contribution.md，避免将长贡献嵌入命令消息；长消息保护拒绝时改用文件输入，不改写已准备的 dispatch 原文。

new/fork Claude worker 仅允许 Read/Glob/Grep，plan/restricted 模式且显式关闭配置 MCP；Codex worker 采用 read-only shell sandbox、approval never、关闭多智能体及配置 MCP。这些约束取决于本机包装器/CLI 的支持，doctor 不足以证明执行效果，需单独 smoke 验证。live 保留用户原权限，提示只读约束不能提供新的强制权限边界。本地会话/转录适配器只读，必须报告 source 与 unknown 字段，不能承诺运行状态；不写 agent 数据库或转录。

真实 Codex new/fork 已成功取得模型结果，但 Windows sandbox shell 命令曾报 1385。核心通过 stdin 附入最多约 180KB 的冻结源码/差异/规则文本；超过预算的材料明确列出，不自动提权/放宽 sandbox，也不把文本审查当命令验证。运行记录包含 transport、host pending/offset、relay policy/guard 证据及无效块事件。

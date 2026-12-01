# 宿主与对方的协作

V1 支持方案讨论、指定输入的代码审查，以及对已有会话的 live 协作。业务代码修改、任务委派、自动合并和发布不在本次协作命令范围。当前 Claude/Codex 对话是宿主，CLI 只调用对方；`--agent` 不是宿主类型。

## 发起讨论或审查

先确认议题、项目、对方和策略。需要一个新分析用 new；需要已有历史但想用另一个模型或 effort 用 fork；用户明确要在已有会话继续用 live。通过 sessions 的主题、名称、项目和来源选择稳定 key。已知当前宿主原始 ID 时传 host-session，禁止将宿主当前会话作为目标；未知时选明确不同的会话，有歧义再请用户选择。

宿主在读取 peer 回答前先写独立分析。建议将提案放在 duo 用户数据目录的 contributions 子目录，保留依据、假设、不同方案、预期风险和验证条件；不用调用 CLI 生成宿主分析。使用 UTF-8，核心启动时保存副本到 run，之后输入文件改动不会重写本轮宿主贡献。

```powershell
$duoData = if ($env:DUO_HOME) { $env:DUO_HOME } else { Join-Path $HOME '.duo' }
$contributions = Join-Path $duoData 'contributions'
New-Item -ItemType Directory -Path $contributions -Force | Out-Null
$contributionFile = Join-Path $contributions ('host-' + [guid]::NewGuid().ToString('N') + '.md')
# $analysis 由当前宿主先独立写好；不要拿 peer 结论替代。
[IO.File]::WriteAllText($contributionFile, $analysis, [Text.UTF8Encoding]::new($false))
```

discuss 用 1 或 2 轮。两轮时必须提供 contribution：第一轮 peer 仅看议题与冻结输入，第二轮再批评宿主原始分析，提出反例与修订。宿主综合双方意见、保留分歧并说明哪些结论尚未验证。review 用 1 轮，必须明确 files，不自动扩大范围；优先 new，注明 prompt-enforced 独立性及未提供资料。fork/live 有旧上下文，不能称为完美盲审。

live 不传显式 model/effort。新建或分叉允许设置；live 沿用目标设置和权限。Claude relay 的额外模型调用要显示在预算中，两轮共 4 次。先用 dry-run 查看计划、配置来源与预算，再按已有用户授权实际发起，不将安装或读取配置误当真实模型调用授权。

## 选择 live 投递方式

Codex 目标且宿主原生 send_message_to_thread 可用时，优先 `--transport host --rounds 1 --json`。核心只准备冻结材料、offset/pending 与 dispatch，返回 awaiting-user / host-dispatch-required；宿主按原用户对明确目标的授权，用 dispatch.sessionId 作为 threadId，将 dispatch.message 原文作为 prompt 发送一次，省略模型/effort 覆盖。保留发送证据后 `duo resume RUN --json`，收取同一会话的 assistant marker。不要再做 CLI agent resume、queue 或切换 transport 发同一请求；工具成功不等于 peer 完成，发送不明时只检查/回收。

Claude 宿主可能没有对应 connector；不可用时采用默认 CLI。Codex CLI 实际是 queue --resume，目标须由可达 daemon 管理；它不能唤醒 Desktop 隔离 app-server，当前提权宿主无法启动 daemon 的限制仍存在。原生 host 路径已真实验证，但不代表 daemon 路径已验证。

Claude 目标由 live registry 提供正式 peerAddress，relay 只用 SendMessage。Node PreToolUse guard 发送前确定性核对地址、完整原文和唯一发送，阻止错目标、内容改写或重复。缺少地址时停止发送，不用标题/别名替代。guard 的发送占用记录不证明投递或完成。

## 收取结果和中断

保存 runId。阶段输出、队列成功和 relay sent 只说明尝试/入队；只有派发后 assistant 转录中的匹配 requestId、snapshotHash 与完整结果通过验证，才能报告该轮完成。来源无法确认或字段未知时保留 unknown，不能根据本地数据库推断当前运行状态。

live 超时或派发结果不明后，报告 delivery_unknown 及 runId，不自动重发。resume 只读取 pending 请求的回复；host 模式需先原生发送，resume 不负责投递。completed 的 resume 返回既有报告。部分回收会返回 remainingRounds，不会自动继续后续轮：向用户明确展示已收取内容、剩余轮数和未完成状态，后续另起明确要求的新运行。review/report 未发布时读 status、raw 和持久化 contribution，不编造完整报告。项目文件漂移时为新快照另建任务。

取消停止本地等待或自有 worker，不会撤回 live 消息或终止用户会话。record 仅追加宿主贡献，不派发请求。把独立判断、peer 建议、分歧、限制、真实验证结果分开说明；不把模型推测写成测试已通过。

无效结果块记录事件后继续等候；不能接受回显模板。live 派发与等待共用每轮 deadline。大型宿主贡献通过文件传入并复制到冻结材料，第二轮引用文件，避免长命令消息；不要改写已经准备的 dispatch.message。Codex sandbox shell 1385 是未执行命令的限制，模型 new/fork 成功也不能代替那些命令的验证。新增运行记录字段和成功 live 不表示所有进程/daemon 问题都已解决。

## 收到 duo peer 请求

按消息里的冻结材料目录和 manifest.json 读取明确范围及适用规则，报告缺失资料和旧历史影响。只讨论或审查，不修改业务文件，不再调用 duo 或启动另一智能体；worker 的 DUO_WORKER=1 会拒绝嵌套发起。

直接在最终 assistant 回复中返回消息要求的 JSON 与完整 DUO_RESULT_BEGIN/END 标记，使用原 requestId 和 snapshotHash。不要通过写文件、工具回显或用户转录伪造回答，不改变原会话模型/effort/权限。需要额外输入时写入 limitations。V1 没有业务修改验收或自动工作树/main/push 操作，见 [源码开发流程](development.md)。

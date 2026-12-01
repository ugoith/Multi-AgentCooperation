---
name: duo
description: Coordinate a discussion or scoped code review with Codex or another Claude Code session using duo, including a user-selected live session and correlated replies. Use for requested peer collaboration; V1 does not delegate business edits.
---

# duo：Claude Code 宿主

当前 Claude Code 对话是宿主，由你直接完成独立分析、综合结果和向用户汇报。CLI 只调用选定的对方，不再启动一个宿主。通常选择 Codex；用户明确选择另一 Claude Code 对话时也可以使用。无法确认当前宿主 ID 时，不把可能是当前对话的会话作为目标。

先读 [宿主操作说明](references/workflow.md)。配置或命令有疑问时，按该引用读取源仓库 docs；已安装的全局 skill 是源文件的薄指针，具体路径来自本机生成的 references/install.json。调用 `duo`；PATH 未刷新时使用该本机引用中的 PowerShell 绝对路径和参数数组，不猜测机器路径。

1. 明确议题、项目、对方和 `new` / `fork` / `live`。用户要求已有对话时，运行 `duo sessions --agent ... --query ... --project ... --json`；向用户展示名称、主题、项目和来源，使用选中条目的稳定 key，不能用列表序号。有歧义才请用户选择。记录未知字段；本地转录或缓存不能证明会话当前可运行。
2. 在读取对方回答之前，将宿主独立分析写入用户数据目录中的 UTF-8 文件，包含依据、假设、方案和待验证点。多轮 discuss 必须传 `--contribution`；核心会保存副本。文件写入本身不代表业务代码修改授权。
3. 发起 `discuss` 或明确 `--files` 范围的 `review`，提供 `--topic`、`--project`、按需 `--context` 和 contribution。V1 讨论用 1 或 2 轮；第 1 轮对方独立分析，第 2 轮批评宿主原始贡献。review 实际为 1 轮，优先用 `new` 降低旧上下文影响。已知当前宿主原始 ID 时传 `--host-session`，避免自调用。
4. `live` 省略 `--model`、`--effort`，沿用目标设置和权限；更换设置应选 fork。Codex 目标默认由 CLI `queue --resume` 投递，要求目标由可达 daemon 管理，不能唤醒 Desktop 隔离 app-server；当前提权宿主无法启动 daemon 的限制不能视为已解决。若宿主确有可向目标投递的原生 connector，可用 `--transport host --rounds 1 --json`，按原用户明确授权将 dispatch.message 原文发送一次给 dispatch.sessionId，再 `duo resume RUN --json` 收取。connector 不可用则用 CLI，不能伪称已原生投递；发送不明时不换 transport 重发。
5. Claude 目标使用 live registry 的正式 peerAddress，relay 仅调用 SendMessage；Node PreToolUse guard 发送前阻止错地址、改写原文或重复发送。relay 另有一次模型调用，两轮总预算 4 次，用户可见。入队或 guard 允许不算完成。
6. 按 `runId` 查 status/report。派发后 `delivery_unknown` 不自动重发；`resume` 只读取 pending live 回复、不负责发送，completed 返回报告。host transport 的 awaiting-user / host-dispatch-required 是待原生发送，先发送再回收，不另做 CLI agent resume 或重复 queue。部分回收明确汇报剩余轮数，后续另起用户明确要求的运行。取消只停止本地等待或自有 worker，不能撤回 live 消息或终止用户会话。

结果区分宿主判断、对方意见、分歧和未验证项。回复必须由核心关联到派发后 assistant 转录中的 requestId 与 snapshotHash，不能从用户粘贴、工具回显或“发送成功”推断完成。审查依据冻结输入；隔离快照和只读工具支持独立性，但不能承诺完美盲审，fork/live 继承旧上下文。

worker 的 `DUO_WORKER=1` 阻止递归协作。收到带 duo 请求标记的任务时，仅按提供的冻结材料讨论/审查并返回所要求的结果标记；不再次调用 duo、不启动其他智能体、不执行业务修改。

Codex new/fork 的模型结果成功不保证 shell 可用；本机 sandbox 命令曾报 1385，应列出未执行的读取/检查，不提权或扩大权限绕过。大型贡献通过文件传入，由核心复制到冻结材料；不塞进 topic 或改写 dispatch.message。

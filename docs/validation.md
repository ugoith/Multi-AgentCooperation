# 验证记录与待验收项

安装/skill 文档切片与运行核心分别验收。以下状态以实际执行结果更新；安装成功、脚本能解析或模型缓存有条目都不能证明真实 live 可用。

| 检查 | 状态 | 说明 |
| --- | --- | --- |
| PowerShell 语法解析 | 已通过 | PowerShell 7 与 Windows PowerShell 5.1；脚本以 UTF-8 BOM 保留中文，JSON/skill 明确按 UTF-8 读取 |
| 临时目录安装/重复安装/配置保留/备份/卸载 | 已通过 | 隔离 DUO_HOME 与两侧 configHome；保留模型/effort，缺失预算补 4，备份保留原始字节；卸载保留配置、备份、runs 和无关文件 |
| 安装所有权/路径边界 | 已通过 | 拒绝覆盖无所有权标记的非空目录和被修改的自有文件；卸载保留修改文件；拒绝 junction 与相对路径逃逸 |
| 参数数组/退出码与动态 Node 发现 | 已通过 | PS7 ArgumentList 与 PS5.1 引用规则；空参数、中文、空格、引号、尾部反斜线，退出码 37；失效配置/安装 Node 路径回退发现 |
| skill-creator quick_validate | 已通过 | 两侧源 skill 与安装薄指针均校验；Codex openai.yaml 长度、$duo 提示和默认自动发现另核对 |
| 生成 cmd → 核心 smoke | 已通过 | 隔离安装 cmd 执行 config show --json，确认绑定 DUO_HOME、configHome 与 maxExternalCalls=4 |
| Environment 广播 | 已通过 | 实际调用广播；隔离 smoke 使用 SkipPathUpdate，真实 USER Path 增删待正式安装验收 |
| Node 内置测试 | 已通过 | 2026-12-01 集成执行 `node --test test/*.test.mjs`，45/45 通过：13核心、20会话、10进程、2发送保护/结果协议 |
| duo doctor | 已通过 | 2026-12-01，本切片实际检查 Node 与两侧 CLI --version，退出码 0、modelCalls=0；结果不代表 live 已验收 |
| Claude new/fork | 用户报告成功 | 2026-12-01，核心集成方报告真实 new/fork 成功；本切片没有重复发起真实调用 |
| Codex new/fork | 用户报告成功 | 2026-12-01，核心集成方报告真实 new/fork 成功；sandbox shell 命令出现 1385 是仍存限制，不能声称命令检查通过 |
| Claude 受保护 live | 用户报告真实通过 | run `2026-12-01T03-27-15-200Z-ca6399fa`，正式 peerAddress + Node PreToolUse guard 投递并取得有效关联回复；不再标为仅入队待回收 |
| Codex host 原生 live | 用户报告完整真实通过 | run `2026-12-01T03-30-05-169Z-3c16ff3c`，host 单轮准备 → 原生发送一次 → duo resume 收取同一会话有效 marker；未重复 CLI queue/agent resume |
| Codex CLI daemon live | 环境限制，未通过 | 默认 queue --resume 要求可达 daemon 管理目标；不能唤醒 Desktop 隔离 app-server，当前提权宿主无法启动 daemon；host 成功不证明该路径成功 |
| live 审查问题修复 | 核心集成方报告已修复 | MCP 配置 regex、回显模板拒绝、长贡献文件引用、PreToolUse 目标/内容/重复保护、无效块记录后继续等候、每轮 deadline；本切片核对源码，不重复发起模型调用 |
| 新增运行记录与进程边界 | 测试通过，边界已记录 | 超时/取消有界返回；PID+创建身份核验；继承管道孙进程与共享gateway排除的10项测试通过。Windows轮询仍可能漏掉首次采样前已退出的包装器后代，不能保证清理未记录后代 |
| new/fork 只读与 MCP 禁用 | 部分验证，边界待验收 | 真实 new/fork 成功不等于完全证明权限边界；配置 MCP 禁用已由核心修正并通过测试，仍需实际工具边界 smoke |
| 最终目录正式安装 | 已通过 | 源码已从 codex/duo-live 快进合并到 D:\Multi-AgentCooperation/main；正式 installer 配置两侧全局 skill 与 USER PATH，安装后 doctor 与活跃 Claude 主题检索通过 |

Codex 冻结文本审查真实通过：run `2026-12-01T03-34-36-996Z-c7e79946`，通过 stdin 读取内联 manifest、规则与 protocol 源码并返回具体发现，无需成功启动沙箱 shell。审查指出占位黑名单覆盖有限，已补充常见包裹占位拒绝；相关协议测试复跑通过。

正式配置：Codex `gpt-6.1-sol/high`，Claude `claude-opus-5-5[1m]/high`。live 模式继承目标设置；Claude relay 使用 low，不能据此声称目标会话思考深度为 high。配置、原始对话和运行材料只保存本机，不进入源码仓库。

Windows 进程清理是采样记录后核验 PID 与创建时间；如果包装器在首次采样前退出，未记录后代可能无法清除，但超时会有界拒绝。此限制不以“全部测试通过”掩盖。Codex Desktop live 走宿主消息工具；当前环境中 standalone CLI daemon live 尚未验收，不将宿主通道成功记作该通道成功。

live smoke 需保存目标选择、计划、预算、runId 和真实状态。Claude relay 每轮多一次模型调用，两轮预算 4。禁止将用户/工具回显当 peer 回答；派发后超时不重发，resume 只能收取已派发请求；部分回收须展示剩余轮数，不自动补轮。未授权时不进行真实模型调用。

host transport 准备状态为 awaiting-user / host-dispatch-required，先记录 offset/pending，尚未投递。原用户授权的原生 send_message_to_thread 发送 dispatch 原文一次后，resume 仅读取关联回复；计划调用计数不是执行证据。上述真实 smoke 来自核心集成方的当前用户报告，区别于本切片亲自执行的安装/doctor/32 项测试记录。新加 transport/guard/deadline 后的完整测试数由集成负责人复跑并更新，不沿用旧 32 项记录宣称全部新特性覆盖。

安装覆盖来自临时目录手工脚本 smoke：重复安装、默认配置保留/补齐与原字节备份、所有权冲突/本地修改保护、非递归卸载保留用户文件、PS5.1/PS7 数组与退出码、动态 Node 回退、cmd → 核心、skill 指针及环境广播。没有新增 test/installer.test 文件，真实 USER Path 增删与最终正式安装仍按对应行独立验收。

`node --test` 不带路径曾将 `test/fixtures/fake-cli.mjs` 当测试入口，因等待 stdin 而没有完成；该尝试已中止，不记作通过。当前项目 npm test 显式选择 `test/*.test.mjs`，上述 32/32 来自该范围实际执行。

交付前以当前 bin/lib 进行契约核对，尤其是：多轮 discuss contribution 检查、未知/不匹配 live model/effort 拒绝、DUO_WORKER=1 嵌套阻止、恢复/取消以及快照边界。本切片不在 lib/bin 修补契约差异；发现差异应向核心负责人报告，并保留待验收状态。

# Haitlify 项目助手：合并后的交付与验收计划

状态：实施中；`fix/assistant-query-task-usability` 已通过修复轮聚焦独立复核并在本地合并到 `main`（`df3ceee`），尚未推送。本文不宣告任何未通过的业务 Gate，也不授权部署、消费模型、重置数据或清理 VM 资源。

## 目标和现状

交付目标仍是：登录并选择项目 → 对话提交需求 → 真实 Hermes/MCP 生成有来源的草稿 → 用户确认不可变版本 → Runner 执行确认版本 → 断言/证据/报告回读 → 接受报告 → 清理与恢复。R1 历史会话已独立通过；单用户/单项目只读用例查询有 UTM 真实链路及独立复核；R2-A 会话级生成受理/回读已通过，但终态停在 `WAITING_WORKER`。R2-B 的可信 Worker 主机与生产接线缺失，R2-C/D、R3、R4 仍开放。原始范围与顺序见 `hermes-assistant-remaining-work.md`、`hermes-assistant-r2-generation.md` 和 `hermes-assistant-delivery-realignment.md`。

合并检查点：`249cc7a` 的首轮独立审查判 `CHANGES_REQUIRED`（任意 503 `detail` 直显）；新增恶意 canary 行为测试先 RED，再改为只显示固定、安全的查询拒绝文案。修复提交 `28c46bc` 的新一轮独立复核 `PASS`（限本问题，不代表产品验收），隔离副本 97/97 聚焦测试与 8/8 附加矩阵通过；父任务前端全量 214 文件/1725 测试、构建与浏览器 API 替身 5 场景退出 0。`main` 已合并为 `df3ceee`，合并树与候选树一致，远端未推送。R2-B 及之后仍按下列 Gate 独立验收。

## 0. 合并检查点与可恢复记录

1. 保留首轮 `CHANGES_REQUIRED` 与 RED 记录；复核新候选的文件哈希、恶意详情不进 DOM、固定拒绝原因可见、UNKNOWN 原键重试与历史恢复。复核失败则在本分支修复整类问题，再冻结并新一轮复核；不搬运旧 PASS。
2. 对最终候选串行运行前端目标测试→全量 Vitest→`npm run build`→浏览器 API 替身（只验界面契约）；只需重跑实际受影响的后端/Runner 门禁，并区分此前已实跑的完整后端与 Runner 基线。记录直接退出码、文件/测试数、失败/跳过数、构建警告。
3. 只暂存经过审查的修复文件并建立可恢复提交。证明 `main` 是候选祖先后合并，回读 `main` 包含候选且合并树与候选一致；从合并点开后续交付分支。工作树和远端各自回读；不自动推送。

## 1. R2-B：可信 Worker 主机与生成派发（首要阻断）

### 路线核查与止损（H1 扩张前）

- 会话级受理切片（仅受理，不派发、不建消息轮、无模型调用）首轮独立复核判 `CHANGES_REQUIRED`：新会话主路径在真实 `ensureConversation` 写回共享会话 ref 时被上下文 watch 清空、从不发 POST（假绿测试）；在途编辑会 abort 并换键，存在重复受理；新 `GET ?requestId` 的跨账号隔离缺回归测试（去掉实时鉴权仍全绿）。已修复：会话创建期间豁免该次上下文失效（改由 `boundConversationId` 承接）、在途快照回填并把输入禁用（未知态同样禁用）、`clearDisplay` 仅在已受理时释放键，未知态不允许清除；409 冲突不再把既有回执显示为成功；建会话异常不再落入无法 refresh 的未知态。补测：真实 ref 写回场景、在途编辑、上下文切换丢弃迟到回执、建会话异常、挂载 `AssistantChatView` 的受理入口，以及后端跨账号/同项目成员/ADMIN/匿名/非法键的 `?requestId` 读回拒绝。变异验证：移除会话变更豁免后新用例变红。复测：后端 `AssistantConversationGenerationHttpTest` 49/49，后端全量 1068 tests（0 failures/errors，11 skipped）退出 0；前端 `vue-tsc` 0、`vitest` 216 files/1752 tests、`build` 通过。仍只受理；页面测试只是 UI 契约，真实 MySQL、VM Gate 与派发链路分别签收。
- 第二轮独立复核判 **PASS（仅会话级受理切片）**：隔离副本目标前端 30/30、全量 216 files/1752 tests、`vue-tsc`/build 均退出 0；后端目标 49/49、全量 1068 tests（0 failures/errors，11 skipped）退出 0。真实共享 ref 写回路径观察到恰好 1 次 generation-request POST、0 次 messages；移除创建期间豁免、在途快照回填、后端实时鉴权三种变异分别在新增回归处变红；双同步 submit 仅 1 次 POST，未知态 UI 不能提交/清除，成功受理后清除显示再提交会生成新键。复核保留两个非阻断边界：直接程序化写入 `form.fields` 可绕过 UI 禁用并清除未知态；创建期间若同时发生用户/项目切换，当前窄豁免需后续进一步收紧。该 PASS 不覆盖 H1/H2、真实 MySQL/VM、Worker 派发、确认/执行、MCP 或清理。
- 独立只读核查确认 `deploy/isolated/worker-pool/worker.py` 每个 incarnation 只创建一个 session、只接受一次 `prompt.submit`，`stored_session_id=null`，不提供 resume/history/approval/clarify；它最多作为**隔离的单次生成任务执行候选**，不能替代 `HermesConversationService` 所需的同一会话多轮续聊及重启恢复。不得把它接入普通聊天的 `HermesGateway` 后称完整助手已打通。
- 多轮对话继续以固定版本原生 Hermes 网关为候选。现有 TCP 路径已有 resume/history 及服务端请求处理，但当前共享连接不能证明用户×项目隔离；启用 `ExecutionUnitPool` 又强制 stdio，而 stdio 冷恢复曾独立复核 FAIL 并回滚（`hermes-tui-gateway-resume-history.md:60-72`）。在复用路线与隔离/恢复路径被真实探针和独立复核证明前，不切换生产开关。单次生成与对话会话必须有清晰的持久交接，不能把前者的 session 当作后者的续聊句柄。
- 固定 pin `d923a5eb487a17c0a68801bba9ef0f56c81040a8` 源码核对：`tui_gateway/methods_session.py::_resume_follow_tip` 在收到旧 stored id 时可重定向到压缩后的 tip；`_resume_response` 将 resolved `ctx.target` 写入 `resumed/session_key`，不是请求 id 的必然回显；`server.py::_live_session_payload` 的复用 live 路径有 `session_key`、未必有 `resumed`；`session.history` 的 `count` 是模型/持久历史行数，`messages` 是经过 `_history_to_messages` 的可见投影，长度可不同。Desktop `group-turns.ts` 也优先消费 `session_key`。当前 `HermesTcpGateway.resumeSession` 强制返回 stored id 等于请求且异常消息拼接整个 result（含消息），只能在未触发压缩的窄场景工作；不能把已有 TCP 方法等同于已通过完整冷恢复。真正改 adapter 前先限定同 profile 中 requested→resolved tip 的可验证归属关系，分开持久请求指针和实际续聊 tip，容忍明确的投影差异但不放宽跨会话身份校验；按原生 pinned handler 测压缩/hidden/deferred/reuse-live/unknown 且接到真实 Java consumer，失败时不静默新建会话。审批/澄清仍需选定传输的 `client.capabilities` 与真实回包证据，不能由另一个传输代签。
- **下一可验证切片先做任务轮接线契约和无模型负向测试，而非继续堆叠 H1 lifecycle。** R2-A 只持久化 `(conversationId, publicRequestId) → generationId`，**不创建聊天消息轮**（见 V83 及 `AssistantConversationGenerationHttpTest.persistsDerivedIdentityAndRequestProvenanceWithoutCallingHermes`）；后续真正受理任务派发时才另行建立与该 link 绑定的消息/轮次账本，不得在 admission 阶段伪造 `SUBMITTED/COMPLETED`。该账本须指向 generation、actor/project/tenant；binding、唯一 grant 所有者及工具草稿 revision 在各自实际产生时再关联。generation 内部 requestId 与公开键不等价。当前任务请求仍保持 `WAITING_WORKER`：无授权 binding 时既不派发 Hermes，也不调用旧 `AssistantConversationLeaseProvisioner.arm()` 二次签发；未知/重复键与撤权保持可对账。只允许同一 generation 的真实 MCP `draft_create` 写入及不可变版本读回产生“待确认草稿”，模型文本 `COMPLETED` 不算成功。该切片先仅冻结生产者→消费者表和测试边界，真正派发仍依赖 H1/H2 门禁。
- 无模型负向回归已新增到 `AssistantConversationGenerationHttpTest`：对已受理且 `WAITING_WORKER` 的 generation，经普通消息端点提交 `task=web_case_generation` 必须 400；该会话不得出现消息轮，generation 不得生成 binding/grant/draft，Hermes stub 的 create/submit 均为零。首轮独立复核判 CHANGES_REQUIRED：未在该测试中证明 generation 非空且数据库状态确为 `WAITING_WORKER`，存在空 ID 的假绿；已补回执状态、非空 ID 和实际数据库行状态断言。新一轮独立复核判 **PASS（仅限此拒绝边界测试）**：隔离副本 47/47 通过；把请求账本状态、generation 状态分别改成其他值，以及移除普通消息 task 白名单，目标测试均在预期断言处失败，非空行有真实来源。复核额外建议 400 后重读 generation 状态，现已补断言；补后聚焦 `AssistantConversationGenerationHttpTest` 47/47（0 failures/errors/skips）退出 0，**该后补行尚未独立变异复核**。修前相关 clean Maven 三类共 68/68、完整后端 1066 tests（0 failures/errors，11 skipped）退出 0，不把先前回执冒充修后全量。这是对**现有拒绝边界**的固定，不是新任务入口、有效 grant、真实派发或独立业务验收；没有行为 RED，也不据此将 R2-B 标成完成。
- 止损：若第二次独立实现/复核仍在同一接线断点 FAIL，停止新增 host/edge 状态机，返回固定 Hermes 版本的原生 gateway 能力、会话归属与真实业务旅程审查。H0 的两阶段 edge PASS 不意味着 H1/H2 已获许可，且不得以重新实现一套多轮模型循环来弥补 one-shot Worker 的范围不足。

### H0 契约与最小实验

- 追踪当前生产调用：`AssistantConversationGenerationService` 的会话 link / `WAITING_WORKER`，`GenerationExecutionCoordinator`、`WorkerPoolGateway`、`ExecutionBindingService`、`AssistantConversationLeaseProvisioner`、stdio/TCP 的固定版本能力。核对 Hermes 固定版本的实际协议/配置构造；不以现代官方接口代替固定版本。
- 设计真实受控主机：从可信宿主派生 pool/slot/incarnation、generation/binding/leaseGeneration、actor/project、镜像与策略身份；定义 provision、双代理无能力 prepare/readback、唯一 grant 提交、双代理 activate/readback、revoke、精确资源删除及删除后的读回/证据。主机控制面不得由浏览器或模型提供身份，平台容器不挂 Docker socket，不借用查询容器或操作者 profile。
- 定义持久 intent/outbox、事务边界和重启对账：外部 I/O 在 DB 提交后；丢 ACK、过期、身份不一致和 crash-left 均保留 UNKNOWN/QUARANTINED，不以容器退出、数据库标志或代理撤销代替物理清理。会话 requestId 与 generation requestId 不假设相同；grant 只签发一次。
- 先核对目标 VM 的 SSH/空间/镜像/隔离网络和已有资源归属。`utmctl ip-address` 缺 guest agent 不是网络故障；以已知主机密钥的 SSH 连接和只读宿主观察为准。无需 VM 的源码契约和负向测试可先做。

### H0 设计复核阻断与必要契约（实现前关闭）

独立只读设计复核判 `CHANGES_REQUIRED`，指出以下三处生产者/消费者不相容。此处是待实现的契约决定，不代表已经改动协议、迁移或生产接线。

1. **能力交接顺序。** 当前 `protocol.py` 的 edge `configure` 要求 capability，而 `GenerationExecutionCoordinator.configure` 在双端 configure/readback **后**才由 `ExecutionBindingService.issueGrant` 取得唯一原始 token，原顺序不可执行。采用两阶段协议目标：先由可信宿主以完整公开身份对两端执行无 token 的 `prepare/readback`，此时 edge 必须保持 `ready=false` 且拒绝业务请求；双端身份和策略精确一致、DB 中唯一 grant 已提交后，协调器只向该身份的两端各执行一次受控 `activate`/交接并精确读回 `ready=true`，**然后**允许本轮 Hermes 派发。这里的“两端各一次”共享同一笔已签发 grant，不能另行 `issueGrant`；原始 token 只经宿主可信控制通道传递，不写配置/日志/回执。任一阶段失败、部分成功或 ACK 丢失，先撤销已签发 grant、隔离并读回两端/物理资源；不重放不确定的交接。实现前用真实 edge 配对实验和 DB 状态测试证明 prepare 时无请求可过、激活前无派发；若固定协议无法实现两阶段，则重新审查顺序，不通过造第二张 grant 或假回执绕行。
2. **完整资源清理。** 当前 `WorkerCleanupReceiptService.ResourceIdentities` 和 `V80` 只容纳单 containerId、networkId 与两个 absent 布尔值，无法表达拟建的 Worker、MCP edge、provider edge、网络和宿主控制资源。可信宿主在 provision 时封存资源清单（每项类型/完整 ID/标签、pool/slot/incarnation、owner、镜像/策略身份），在 allocation 时将 generation/binding/leaseGeneration 与该清单持久绑定，在 cleanup 请求时附上 cleanupEpoch；这些身份不能在创建资源时凭空预填。清理时逐项删除并从宿主再次查询确实消失。新版本回执/verifier 与**新增迁移**须绑定清单摘要和每项删除读回，不改写 V80；任何项缺失、标识不匹配或无法验证均保留 `UNKNOWN`/`QUARANTINED`，不能提交 CLEANED、释放单元或复用。现有 `provisioner.py cleanup --dry-run` 还校验资源类型、完整 ID 和标签，但没有真实删除和删除后读回，不能充当清理证明。宿主控制 socket/目录若在该生命周期内创建，也须列入资源清单与验证，不以布尔值概括。H1/H2 仅可接入新的完整清单 verifier；旧单容器回执路径在新 Worker 拓扑下必须拒绝，不能作为释放单元的旁路。
3. **任务轮来源与唯一 grant 消费。** R2-A 在 `assistant_conversation_generation_requests` 中存公开 `(conversationId, requestId) → generationId`，而 generation 自用另一 requestId；当前 `AssistantConversationService` 只接受普通文本/`QUERY_CASES`，`AssistantConversationLeaseProvisioner.arm` 按文本轮 requestId 查 generation 且另行签发 grant，不能原样作为生成任务消费者。R2-A **仅受理 generation，不创建 message/turn**；待 Worker 授权就绪、真正开始任务派发时，才在发送前持久绑定指定 message/turn 与已有 link、generation、actor/project/tenant。binding/授权单元在分配后关联，不可变草稿 revision 只在真实工具写入并回读后关联；这些实体不能在受理时伪造。发送方按 link 查 generation，不再假定两个 requestId 相等。授权协调器是**唯一** grant 签发者；会话侧仅消费已经提交、按本轮绑定且范围有效的一次 capability/不透明 lease，不调用第二次 `issueGrant`。普通聊天与只读查询仍按现有隔离路径；任务型调用在未就绪、无链接或任何归属不一致时不发无工具 Hermes 请求。终态必须由同一 generation 的 MCP 草稿写入及不可变版本回读成立，文本 `COMPLETED` 不证明草稿成功。

上述三项先在 H0 做普通成功路径和失败补偿的生产者→消费者表、迁移/兼容性评审与源码契约测试；独立复核将 H0 判为可实现后才进入 H1 写入/真实主机 Gate。

| 边界 | 持久状态/唯一责任方 | 下一步许可与回读 | 不确定/失败的停止状态 |
| --- | --- | --- | --- |
| 会话受理 | `conversation_id + public_request_id → generation_id`；平台创建，初态 `WAITING_WORKER` | 只读状态；不能调用 Hermes | 保留原键对账；不得再生成一份 |
| 资源 provision | 受控宿主封存完整资源 ID/标签与 owner/incarnation；平台记录清单摘要 | 精确资源与隔离读回后才可注册；首次注册仍不可直接复用 | 未知资源归属必须隔离；不能以现有 query-gate 容器代用 |
| 绑定/准备 | DB 原子分配一笔 generation/binding/lease；宿主两端仅接收公开身份 | 两端 `ready=false`、拒绝转发，精确身份读回 | 部分准备/ACK 丢失不发 grant，持久隔离并撤销已准备的边 |
| 唯一能力提交/激活 | 协调器在一笔 DB 事务签发唯一 grant；提交后原始 token 由可信控制通道一次性交给每个指定 edge | 两端独立读回 `ready=true` 且完整身份一致，才允许任务轮派发；回执不含 token | 一端失败/超时：先撤销 DB grant，隔离并处理两端；不得重签或盲重投 |
| 任务轮/草稿 | 会话持久 link 指向指定消息轮、generation、binding 与既有授权；不二次签发 | Hermes 受控工具实际写入草稿；按同一 generation 读回不可变 revision 才展示待确认 | 模型回复/空工具集不能宣告草稿；未知轮次先读账本对账 |
| 撤权/清理 | 宿主按 owner/incarnation 和 cleanupEpoch 清点全量资源；可信 verifier 对每项删除后读回 | 撤销能力与两个 edge 后删除三容器、网络及归属控制资源；完整回执与单元释放同事务 | 任一资源未证实消失则 `UNKNOWN`/`QUARANTINED`，禁止复用 |

此表描述目标协议，不是当前已实现的状态机；正式字段、迁移及幂等序列要由 H0 契约测试收敛。两端 capability 的消费动作虽各执行一次，但必须引用同一已提交 grant，不能把它们误解为一次网络发送或两张 grant。

修订后的 H0 契约经新一轮独立只读复核判 `READY_FOR_IMPLEMENTATION`，仅限设计可实施性；完整清单回执和任务轮接线仍未实现。H1 实测需证明 binding TTL 内能完成真实模型与工具写入；超时不得虚报草稿成功。

### H0 两阶段 edge 协议检查点（本地通过，非生产验收）

- `protocol.py` 增加单次 `prepare(public)` → `activate(public, capability)`；准备态仍 `ready=false`，旧的 `configure` 不可覆盖已准备的身份，准备态与激活态均可按完整身份撤销。`edge.py` 的宿主控制 socket 增加精确 `prepare/activate` 操作；`provisioner.py` 对两种操作分别核对 ACK 与独立 status，原始 capability 不写入回执。
- 协议新测试因缺 `prepare` 报错属于接口前置失败，**不计行为 RED**；真实 edge 新测试在 `activate` 后仍 `ready=false`、控制 CLI 新测试因拒绝 `prepare` 而失败，属于行为 RED。修复后聚焦 `test_protocol.py` 3/3、`test_edge.py` 3/3、`test_control_readback.py` 10/10 通过，另有 provisioner、控制不确定性/原子性、edge framing/有界调度五组分别 2/2、16/16、9/9、12/12、26/26 通过，均为本机 Python 3.9 开发级回归。
- 本机全量 worker-pool suite **未通过**：207 个测试、25 failures、16 errors、4 skipped，进程退出 1；失败集中在明确要求 Linux/CPython 3.14.7 的 worker lifecycle/cleanup 测试，本机 Python 3.9/macOS 不符合其前置条件。此失败不得被上述聚焦结果掩盖，也不得称整个 worker-pool Gate 通过。VM 系统 Python 为 3.12.3，另有 Python 3.14.10；两者均不满足 `worker_lifecycle.py` 固定的 **3.14.7** 与受审 `subprocess.py` 哈希约束，尚无该固定解释器的有效全量测试回执。没有为测试改变 VM 或借旧容器冒充新 Worker。
- 此切片只验证本地协议/进程行为，未建立双端同一 grant 的生产协调、持久 intent/outbox、完整资源清单回执、VM Linux 隔离、模型调用、草稿或清理。首轮独立代码审查判本地两阶段机制 PASS，但指出生产入口仍接受旧 `configure` 的绕过风险；已先用真实 edge 进程在默认生产模式复现 RED，再令 `configure` 仅在显式回环 `--local-test` 模式可用，默认生产模式下 MCP/provider 两种角色均拒绝，同时不影响 prepare/activate。修复后八组相关测试分别为 3/3、4/4、10/10、2/2、16/16、9/9、12/12、26/26，均退出 0。新一轮独立代码复核判 **PASS（仅 H0 本地协议检查点）**：隔离副本重跑并用撤去门禁的对抗变体证明双角色测试都转 RED；默认生产及 `--internal-test` 两种模式都拒绝旧配置，CLI 双角色 prepare→activate 读回通过，候选哈希前后相同。不等同 H1/H2 生产验收。
- H0 本地代码冻结提交 `2ab0fdb`（传输时 HEAD 为仅追加文档的 `574e66e`，worker-pool 源码与 `2ab0fdb` 一致）：已将该提交下 `deploy/isolated/worker-pool` 的 43 个 tracked 文件打成源码归档，SHA-256 `cf3abff5bc98cbcf8b1441ef6160f4518a839d699cfd9cb29a197fd306716d72`；VM 回读同一摘要，解压到独立路径（未覆盖现有 query-gate 源树）。VM 系统 Python 3.12.3 下，`test_protocol.py` 3/3、`test_edge.py` 4/4、`test_control_readback.py` 10/10 均退出 0。该验证是 Linux 上的本地测试进程，不是 3.14.7 全量生命周期、容器网络隔离、真实模型/工具授权或物理清理 Gate。VM 新增的归档/独立目录暂保留以供证据回读；未改动原有容器/网络/数据。
- VM 独立目录复测：Python 3.14.10 执行完整 worker-pool suite 为 **209 tests / 25 failures / 16 errors / 5 skipped，退出 1**；两类 lifecycle/cleanup 测试被 `worker_lifecycle.py` 固定版本预检拒绝。另一个非生命周期失败是 `test_rpc_fixture_cleanup.py` 直接装载 fixture 时缺上层 `gate` 导入路径；在测试文件显式加入本包路径（提交 `bb7d1b8`）后，本机 3/3、VM 3.14.10 下 3/3 均通过。VM 再串行运行除两类生命周期文件外的 **16 个 suite、161 tests、0 failures、0 errors、5 skipped（156 passed），退出 0**；跳过项不计 PASS，且此筛选运行绝不替代完整回归。VM 系统 glibc 为 **2.39**，已有 Python 3.14.10 的 `subprocess.py` 摘要与门禁要求不一致，主机即使单装 Python 3.14.7 仍不满足已审 glibc 2.41；H1 生命周期需单独提供固定镜像/隔离运行时并核对解释器、libc、`subprocess.py` 摘要、依赖和磁盘预算，再跑整套测试。不能为了绿灯修改固定版本、哈希或宿主 libc，也不能借现有 query 容器充当 Worker。
- `bb7d1b8` 的独立聚焦复核判 PASS：在无 PYTHONPATH 的隔离副本内，修前 `test_rpc_fixture_cleanup.py` 的 3 个用例均因缺 `gate` 报错，修后 3/3 通过；移除 fixture 清理逻辑会让具体断言失败。它仅是测试加载路径修复，不减少生命周期红灯。归档布局对 `test_scratch_portability.py` 仍有跨目录 `apps/web` 依赖；当前无 Node 时相应用例跳过，不能据此声称 worker-pool 子树归档完全自包含。
- H1 运行时选择：`worker_lifecycle.py:38-77` 同时钉住 Linux/aarch64、CPython 3.14.7、glibc 2.41、`subprocess.py` 摘要和原生 SIGCHLD/waitid 前置；VM 主机 Ubuntu/glibc 2.39，不能靠安装 Python 或就地升级系统 libc 解决。Debian 13 trixie 官方 arm64 `libc6` 为 glibc 2.41（[Debian 包索引](https://packages.debian.org/trixie/libc6)）；uv 官方支持请求精确 Python 补丁版本（[uv Python versions](https://docs.astral.sh/uv/concepts/python-versions/)），但**下载到的解释器和源码哈希仍须实测，不能仅凭版本号放行**。拟在 VM 上使用独立、固定摘要的 Debian 13 arm64 运行镜像内 CPython 3.14.7，先只做源/ABI 预检与受控测试，不复用 query-gate 镜像、不更改宿主 libc。现有 VM 根分区仅约 3.7G 可用，实际镜像下载/构建前需读回精确压缩/解压估算与预留空间；资源不足时保持 BLOCKED，不清理旧资源来挤出空间。之后还要逐一确认 Linux 网络、物理回收和真实业务链，而不是把套件绿灯视为 H1 成功。

H1 运行时入场顺序：先核对目标镜像的 arm64 摘要、压缩/解压空间及 VM 余量；再在隔离运行时内逐项读回 Python 精确版本、glibc、`subprocess.py` 哈希和 SIGCHLD/waitid 前置；任何一项不符即停，不改源码门禁或宿主 libc。只有运行时与源码均匹配后才运行 **未排除任何测试** 的全量套件，记录失败/错误/跳过及退出码；随后才能评估受控单槽、网络和真实清理。镜像来源、下载和磁盘资源未验证前不进行 H1 容器创建。

镜像来源探测：VM 上查询 `docker.io/library/python:3.14.7-slim-trixie` manifest 时 Docker Hub 授权请求超时（退出 1）；本机同一 tag 的 registry HEAD 连接被重置（退出 1）。[Docker Hub 标签 API](https://hub.docker.com/v2/namespaces/library/repositories/python/tags/3.14.7-slim-trixie) 返回索引 `sha256:51dafde81dbdb6ebde285137a295cf18a47ca95234fe388a343719cb97305b3d`、Linux/arm64/v8 子清单 `sha256:67994a05c712036dbfc4385b4bceafc0ce20df950f54b9ea355582c153bf6157`、该变体的报告 size=43737724 字节；标签 API 的摘要/size 是元数据，**尚未从 registry 取回子清单、逐层大小、解压空间或校验实际运行字节**。不能把索引摘要当 arm64 镜像摘要，亦不能拿该 size 充当磁盘总需求。本轮未拉取/构建镜像；目标源可达并核对子清单、层大小、余量与运行时哈希之前，H1 运行时 Gate 保持 BLOCKED。

H1 静态先决项与 VM dry-run：`provisioner.plan` 原先还列着“configure 双端后 admission”，与已经通过的 prepare→唯一 grant→activate 顺序不符；新增断言先行为 RED（2 tests 中 1 failure、退出 1），同步改先决项与 README 后本机 2/2、VM Python 3.14.10 下 2/2 均退出 0（提交 `0ff2d38`，三个文件 VM 哈希与本地一致）。VM 用独立副本运行 `plan --config pool.example.json` 退出 0，但回执明确 `verdict=BLOCKED`、三个拟建服务和 internal 网络仅是建议，**未执行**任何 `prepare_commands`、`apply`、容器创建或隔离规则。其镜像摘要/slot 值为测试样例，不能用于部署。

### H0 只读现场核对回执（未进入 H1）

- 已通过已知主机密钥的 SSH 连接 UTM Linux；Docker daemon 可读。当前 4 个在运行的容器为 query-gate 三服务及既有 containerlab，均未停止、修改或复用。VM 根分区 30G、已用 25G、剩余约 3.7G；内存 7.7Gi、可用约 5.5Gi。镜像清单尚无独立 Worker/双 edge 的固定摘要镜像，不能凭现有 query 镜像宣称 H1 就绪。
- 当前 UTM 带两个 shared NIC（一个标记 isolated），宿主/来宾有两个网段和两条默认路由；既有 Docker bridge 仅是查询栈与默认网络。这些是部署设计的风险输入，不授权改网卡、删容器/镜像/卷或清理磁盘。H1 前需确认真实隔离网络和镜像来源、测量镜像及持久证据所需空间，并预留对现有服务的保护和回滚余量。
- 生产源码中 `GenerationExecutionCoordinator` 无 Bean/调度调用方，`WorkerPoolGateway` 的默认 configure/readback/grant/revoke 返回 UNKNOWN；`deploy/isolated/worker-pool/provisioner.py` 明确 `apply/start` BLOCKED。故此回执只关闭 H0 的可达性/资源现状探测，不关闭 H0 设计、H1 主机 Gate 或 H2 生产接线。

### H1 最小真实单槽

- 会话级受理切片第二轮独立复核已 `PASS` 后，候选 `feat/assistant-conversation-admission-ui` 以 fast-forward 合入本地 `main`（候选 `d132533`，合并树与已验证树一致），并从该点建立 `feat/assistant-h1-runtime-preflight`。下一步只做 H1 运行时/镜像/资源的只读预检：不创建容器、不改网络、不清理 VM、不拉取镜像；任一固定元组、arm64 子摘要、逐层大小或磁盘预算无法实测即保持 `BLOCKED`。H1 预检不把前端/后端 H2 mock 绿灯当作真实 Worker 成功。
- H1 只读预检已执行且保持 `BLOCKED`：VM `aarch64`、Docker 29.6.1，但 Ubuntu glibc `2.39`（要求 `2.41`）；现有解释器 CPython `3.14.10`（要求精确 `3.14.7`）；`subprocess.py` SHA-256 为 `7fa4af83422024a19e64a80937f6c8094244c3397372a495b348dfbe44a5dd72`，不等于固定审计值 `6628ffdd65c093a6c08cae01ffe82877d3ced515aac9e7be0cff16512c30a7d9`；直接运行 lifecycle entry 返回 `BLOCKED: lifecycle preflight`、退出码 2。固定 tag 的 arm64/v8 子清单已从 registry 读回：`sha256:67994a05c712036dbfc4385b4bceafc0ce20df950f54b9ea355582c153bf6157`，4 层压缩大小 `[30189691,1275314,12272470,249]`，config 4957，压缩总量 43,742,681 字节；但尚未下载/解压/运行镜像，不能把压缩大小当最终磁盘预算。VM 根分区约 30G、可用 3.5G；现有 query-gate/containerlab 容器未改动，未创建 Worker/edge、未改网络、未清理资源。即使镜像来源已可核对，glibc/Python/stdlib 审计元组仍不满足，H1 不进入容器或全量 lifecycle 测试。
- H1 运行时 Gate 已在本机固定摘要镜像 `haitlify-isolated-hermes@sha256:b444f0d442648f302283c8063e465606cde42599c3ecc1c8c01e49b37c5f9ce5`（Debian 13 trixie、glibc 2.41、CPython 3.14.7、非 root、只读根、挂载只读）内实际运行，不再被预检拒绝。首次可运行即暴露 1 个真实缺陷：slow-drip 控制流跨过 25ms drain 时间上限时，安全 `error` 终帧与 drain 共用同一个已耗尽的 250ms 窗口，写入抛 `deadline`，进程静默退出 1 且**没有任何终帧**。修复是把终帧与待发送 stop ACK 放到 drain **之后**新开的 250ms 窗口（上限为执行 deadline），使 drain 无论耗尽还是超时都不能吃掉唯一的上报预算；`test_slow_drip_at_time_barrier_fails` 由 RED 转 GREEN。证据：`test_worker_lifecycle_handshake.py` 30/30、`test_worker_cleanup_evidence.py` 18/18、全量 `discover -p 'test_*.py'` 209 tests / OK / 4 skipped / 退出 0、生命周期变异门 `18/18 DETECTED`（新增 `terminal-window` 反证，证明该终帧行为已被测试钉住）。测试宿主须带 `--init`（PID 1 回收孤儿）并挂载完整仓库；否则 `test_worker_rpc.py`、`test_worker_signals.py`、`test_scratch_portability.py` 会因容器内僵尸孙进程与路径深度假红，这不是实现缺陷。本条不进入真实单槽、网络、模型或清理，仍需真实 Linux 主机 Gate。
- 在 VM 上另建受控 Worker、MCP edge、provider edge；镜像固定摘要，专用用户、只读/最小挂载、独立网络与凭据通道。默认禁止生成开关，先用受控单槽演练并读回真实身份和状态；任何一端未证明就不得授权模型工具。
- 按 H0 两阶段身份准备→唯一 grant 提交→双端激活/读回→派发的顺序验收，随后撤销、完整清单逐项物理清理和第二次复用；注入超时、错身份、ACK 丢失、并发、崩溃和清理失败。主机不确定时保持不可复用并给出负责人/处置状态。
- H1 真实 Linux 宿主/网络/清理和 MCP/provider 分别签署；macOS 测试、mock、健康状态不能代替。没有经用户明确授权的新增 VM 容器/网络、模型预算或清理动作时只进行预检和非破坏性探测。

### H2 生产接线

- 由真实 host adapter 接入 Spring 的 generation 分配→binding→双代理无能力准备/精确读回→唯一授权提交→双端激活/精确读回→按持久 link 的任务轮 MCP→Hermes 派发。草稿只接受工具实际写入、归属和不可变 revision 的回读；无单槽保持 `WAITING_WORKER` 或明确失败，绝不降级无工具文本成功。原 coordinator 的 configure-before-grant、edge 的 capability-required configure 和会话侧二次签发均需按 H0 契约联动改造，不得仅改装配让旧路径误过。
- 测试按行为 RED→GREEN：越用户/项目/租户、撤权、重复请求、双代理错身份、重复 grant、响应丢失、过期、重启、隔离/清理失败；先相关测试，再前端全量/类型构建、后端 clean 回归、目标 MySQL、VM 真实 Gate。每次独立复核冻结候选，FAIL 修复后重新复核。

## 2. R2-C/D：确认、确定性执行、报告

1. 会话→generation→draft 的持久来源和 actor/project/revision/digest 逐层校验；确认卡展示目标、环境、执行范围及版本，只有用户明确确认才改变业务状态。
2. 执行入口只接受服务器保存的已确认版本及幂等请求键；不接受客户端 spec 覆盖，不再让 `AssistantTaskService` 二次调用 Hermes 重新规划。Runner 实际断言、截图/证据、取消/UNKNOWN 与清理状态分别回读。
3. 报告由运行事实生成、接受绑定不可变 revision；清理失败单独展示并禁止资源复用。会话卡通过受保护的导航打开准确实体。
4. 在 VM 以明确授权的可回收测试记录跑完整 UI→模型→MCP→草稿→确认→Runner→报告→清理与第二轮追问，记录全部实体关联、工具序列、模型版本/回退、直接退出码和读回证据；替身与真实结果分开。

## 3. 产品能力与界面诚实性（R2 首条闭环后）

- 建立“入口→业务 API→权限→确认→读回→清理”矩阵：查询用例/执行/报告、生成、修改/删除、API 执行、缺陷整理。未接通的任务禁用或明确标为不可用，快捷填词不等于功能完成；结构化任务卡只消费服务端白名单事实，不解析模型散文执行操作。
- 更新 README/部署说明的当前能力与边界：已验证的只读查询、`WAITING_WORKER`、默认开关、VM Gate 和未完成的全链路。保留历史失败并加当前有效结论，勿改写旧证据。
- 补齐会话历史超过 50 条的浏览入口、首次加载失败重试；检验桌面/移动端首帧、遮挡、键盘、在途状态和状态来源。界面问题在独立前端切片验证，不拿单测或 API 替身声明真实模型通过。

## 4. R4 发布与运维验收

- VM 隔离测试环境先预检资源/端口/镜像/secret/回滚，使用项目专用账号和数据；不动本机已有服务、不碰旧项目容器/卷。部署工件的提交/哈希与运行字节码/前端资源匹配后才验真。
- 验证 MySQL 并发与迁移、登录与授权、用户×项目隔离、过期能力、取消/重启/对账、资源回收、报告接受、回滚与恢复。CI 的 live gate 若条件跳过，记 NOT_RUN，不写 PASS。
- 真实业务验收独立复核按整条原始工作流签署；只有 R2 完整旅程、R3 覆盖矩阵和 R4 实盘均通过才宣布团队可用或生产就绪。遇到环境或预算阻断，保留 BLOCKED 及下一步，不扩写平台内部状态机来掩盖断点。

## 5. 非阻断维护（不抢 R2 主线）

- `:deep` CSS 构建提示、大于 500 kB 的前端 chunk、宽的 `appWorkspace` 测试入口与历史会话体验按测量结果单独立项；每项小改只跑相关检查。别以重构或警告清零取代真实业务 Gate。

## 进度记录方式

每阶段独立提交（仅当用户授权）、记录提交/候选哈希、测试命令与直接退出码、测试数和跳过数、VM 实际资源句柄与读回证据、复核结论、未关闭 Gate；不把凭据、手机号、capability URL、真实业务数据或日志原文写进仓库。计划与证据分开；验收失败保留原始记录，再记新一轮修复和复核。不推送、不删除或重置 VM 数据，除非另获授权。

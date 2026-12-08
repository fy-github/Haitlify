# Hermes 项目助手剩余工作实施计划

状态：用户已授权「先写 plan 然后进入实现」。这是原计划的续篇，不缩小原定交付范围。

关联：`2026-12-03-hermes-project-assistant-chat.md`。此前 Slice 1 和 2a 的独立 PASS 仅覆盖聊天入口/停靠面板，不覆盖真实模型与业务闭环。

## 现状与边界

- 前端已具备单会话聊天、项目选择、显式刷新、全局停靠/抽屉、上下文清理和未知请求幂等保护。
- `AssistantConversationController` 目前只有创建、发消息、读消息；`AssistantConversationRepository` 存储会话身份及消息，尚无前端可用会话列表。
- `AssistantGenerationController` 提供生成受理和回读，MCP 已有 `generation_context/draft_create/draft_get`。不能把这些组件存在视为模型生成链已经贯通。
- 草稿/执行/报告服务存在；旧前端链路仍要求身份字段和手工 spec。新对话控制面不照搬这些 payload，不由用户拼装内部参数。
- 使用 Hermes 原生规划/工具循环；平台仅承担权限、业务快照、授权、幂等、可观察状态和审计。不另写模型规划循环。
- 官方依据：https://hermes-agent.nousresearch.com/docs/developer-guide/programmatic-integration 。按实际固定版本逐项验证；官方当前协议能力不等于现有 Java 传输已实现。

## 交付主线与依赖

### R0：先核实并冻结第一条业务旅程

源码追踪一条完整旅程：选项目 → 需求对话 → 从需求快照受理生成 → 分配隔离执行单元/绑定工具授权 → Hermes 调用 MCP 产生草稿 → 回读并展示不可变版本 → 用户确认 → Runner 执行确认版本 → 运行事实/清理 → 报告生成与接受。

产出：现有方法与缺失连接表；实际安装/固定 Hermes 协议的能力矩阵；测试资源、权限和运行开关的前置条件清单。不得借用操作者 profile、第三方凭据或生产业务数据。缺少授权的真实模型消费或部署动作单独列 BLOCKED，不用替身冒充真实 Gate。

### R1：业务旅程的会话基础（可与 R0 源码核对并行）

1. 增加只返回当前登录用户、当前授权项目的会话列表 API；严格分页与稳定排序，不返回 runtime stored id、凭据或他人会话。
2. 前端从服务端选择历史会话，加载该会话消息；未决请求期间禁止换会话，不丢掉未知提交的 requestId。
3. 会话切换首次回读成功前不得发新消息；最新未决 USER 消息必须重新建立发送门禁，不能因本地 pending 丢失而解锁。
4. 登录/项目/租户切换、关闭后重开、快速切换和失败时均保证旧异步结果无法污染新上下文。
5. 列表只读不触发模型、生成、执行。不开启新的配置页，不把列表当成最终交付。

### R2：连接第一条模型生成→确认→执行→报告旅程（主优先级）

前置接线核对（已读源码，不代表实测通过）：
- `AssistantConversationLeaseProvisioner` 按 actor/project/requestId 找生成及 ACTIVE binding，缺失时无工具；普通文本 COMPLETED 不证明任务草稿存在。任务轮必须明确缺工具状态，不退化成无工具“成功”。
- `GenerationExecutionCoordinator` 当前无生产注册；`WorkerPoolGateway` 是默认 UNKNOWN 的接口契约。禁止直接注册虚构 unit 并调用 `confirmUnitCleaned` 来假装完成实际隔离/清理。`ExecutionBindingService:297` 明确该回执只能由可信适配器确认实际清理；必须接真实 provision/readback/cleanup 路径，否则此 Gate 保持阻断。
- stdio `HermesTuiGateway` 缺少 resume/history，而执行单元池选择 stdio；TCP 的实现不能替代该实际调用路径。因此先补 stdio 会话恢复/历史契约，保持同一传输上的关联和错误语义；真实固定版本探针另验。
- 模型产物与会话必须持久关联，不能仅靠不同会话可能重复的 requestId 推定归属。确认、执行、报告端点都先从会话本人及持久链接验证实体归属，再调用现有服务。旧裸 operationId/tenantId 请求不是新入口的权限依据。
- `AssistantTaskService.run` 包含另一次 Hermes 调用。新模型已产出的确认草稿执行不得再次规划替换版本；需要最小抽出确定性已确认草稿执行路径，并保留旧行为兼容测试。

1. 在完成 R0 生产者/消费者核对后，连接对话消息与 generation/binding 的因果关系；身份由后端登录态和会话记录派生，模型不能提供授权字段。
2. 版本化工作流卡片由后端真实账本投影，必须带宿主任务/产物标识、项目、版本及状态来源。仅展示枚举白名单动作，不解析模型自然语言/Markdown 中的命令链接来执行业务。
3. 以当前 MCP 草稿能力为起点；草稿来自模型工具真实写入，不用用户 JSON 或预设脚本充当生成结果。工具产生草稿不等于确认或执行。
4. 确认卡展示目标、环境、变更/执行范围与版本。确认绑定 actor、项目、动作、revision/digest；修改后重新确认。确认与执行分开，不把 Hermes approval 当业务授权。
5. 执行请求引用服务器保存的已确认草稿，禁止客户端重传任意 spec 改写待执行内容。幂等键由受控入口固定，同请求重试不重复 Runner 派发。
6. 运行卡展示实际 Runner 状态/断言/证据链接；失败、等待用户、UNKNOWN、取消请求与最终状态分别表达。取消不声称撤销已完成副作用。
7. 报告以运行证据生成，接受绑定具体不可变 revision；回读独立 reportState。清理失败独立展示负责人/待办，不吞掉业务结果、不虚报资源回收。
8. 对话卡打开对应业务工作区时走现有导航守卫，保留项目和具体实体，不能只切到一个通用菜单就称实体联动成功。

### R3：原生交互与其他平台功能覆盖

在 R2 首条完整业务旅程接通后，再扩展：任务菜单能力清单、查询用例/执行/报告、修改与删除确认、API 执行、缺陷整理等。先列平台功能→现有业务 API→权限→确认策略→读回→清理矩阵，未接通的选项禁用并说明，不用快捷填词冒充功能完成。

原生事件/审批/澄清接入按选定传输逐项实现：capabilities、server request 关联响应、session/history/resume、取消与重连。仅展示已收到的事件，不合成流式文字或工具成功。任意 shell、配置、MCP 管理和凭据不向普通用户开放。

### R4：真实环境验收与交付

1. 使用明确授权的隔离环境和可回收测试记录；不修改默认 Hermes profile 或生产开关。
2. 固定运行版本、记录真实模型（包括 fallback）、工具序列和宿主 request→conversation→generation→draft→run→report 对应关系。
3. 完整 UI 旅程由真实模型与 MCP、Runner 执行；验证第二轮追问、错误恢复、权限拒绝和清理读回。替身测试只证明接口/布局。
4. 验证用户×项目隔离、过期授权、未知重试、重启恢复和取消竞态；单独记录 SQL 测试后端与目标数据库差异。
5. 独立复核按原始用户工作流签署，不以分阶段 PASS 相加得出整体验收。

## 验证与复核纪律

- 每个增量先行为 RED→最小实现→GREEN；编译/导入错误不算 RED。
- 测试串行：新增/受影响目标 → 前端全量/类型构建 → 后端 clean 相关回归 → 浏览器 → 需要时真实 Gate。精确记录 tests/failures/errors/skips 与进程退出码。
- 新 API 用真实 Spring 鉴权/数据库测试，涵盖跨用户/跨项目/停用/撤权/分页；前端测试使用实际序列化形状，包含 nullable 字段。
- 每次独立复核前冻结候选文件哈希；复核期间不编辑范围内代码。修复后重新复核，原失败证据保留。每个切片最多两轮修复复核；同类失败反复出现则停止增加业务逻辑，回到根因/设计检查。
- 浏览器验证停靠与深链、响应式边界、初始帧和稳定态、命中遮挡、键盘交互；所有临时进程/页面均回收。
- 不 commit/push，不清除已有未提交改动。必要的新迁移可作为后续代码增量审计，但不对生产数据库执行；不要改写历史迁移。

## 完成判据

R1 的会话恢复只是内部里程碑。只有 R2 完整真实旅程、R3 功能覆盖矩阵及 R4 独立业务验收均完成，才称剩余工作完成。遇到环境/授权阻断时报告具体缺口及已实现边界，不把该项移成「未来扩展」。

## R1 实施回执（待独立复核）

- 后端新增 `GET /api/assistant/conversations?projectId=&limit=&offset=`：按当前登录 actor、租户和项目过滤，ADMIN 也只读自己的会话；`created_at desc, id desc` 稳定分页；DTO 不泄露 requestId、actorId、tenantId、storedSessionId；未新增迁移。
- 前端增加历史会话列表与安全恢复：选择会话只读消息，不触发模型；初始历史失败禁止发送；恢复 `SUBMITTED/UNKNOWN` 的最新 USER 消息时保留原 requestId 并重新建立门禁，不自动重放；未决期间禁用项目/会话切换。
- 父任务验证：前端全量 212 文件 / 1682 tests，R1 相关 54 tests；`npm run build` 成功；后端 `AssistantConversationRepositoryTest` 7 + `AssistantConversationHttpTest` 16 通过；浏览器 mock harness 5 场景通过；`git diff --check` 通过。以上均为实现者回执，待独立复核，不等于 R1 PASS。
- R2 仍未实现：聊天消息尚未在生产路径受理 generation、建立真实 binding/MCP 工具授权，也未提供会话级草稿确认、确定性执行、运行事实和报告端点。
- 独立复核 `deleg_927d7bc9` 判定 R1 FAIL：历史 `MessageView` 没有 requestId，恢复 UNKNOWN 后无法用原幂等键显式重试；`loadConversation()` 只读 offset=0 的前 50 条，超过 50 条会话可能漏掉最新未决 USER 消息。另需补充 ADMIN 跨项目/跨租户组合测试与 workspace 竞态单测。

### R1 FAIL 修复候选（尚待父任务独立复核）

- 历史消息只为当前 actor 的 USER 行输出原 requestId；ASSISTANT 和异主行省略该字段，未扩大列表 DTO。前端校验键格式、重复键与缺失字段；明确 null 时保留未决门禁且禁用重试。恢复 UNKNOWN 的显式重试复用原键和原文，不生成新键、不自动 POST。
- `loadConversation` 先发现 total，再读取末尾 50 条；最终窗口未覆盖 total 时失败关闭。恢复的 messageId/turnId 用于后续显式刷新对账；旧页不用于重建最新未决状态。
- workspace 竞态测试发现额外 R1 门禁问题：原始 selector 与派生 project 的同步 watcher 顺序会重置 historyReady，登出也会遗留 conversationLoading。已统一按派生 project/tenant 监听，并在清理时重置 loading；传输注入仅用于真实 repository 边界测试。
- 行为 RED：requestId 响应校验 2 失败；历史恢复/尾窗 6 失败；非法键/重复键 4 失败；workspace 4 失败；后端 owner requestId JSONPath 1 失败（0 errors/skips）。后端/恢复代码曾先落实现，随后仅撤回本轮对应映射/恢复逻辑并实跑上述行为 RED，再恢复修复；未回滚既有 Slice 改动。
- 最终验证：前端全量 **214 文件、1707 tests、0 failed**，退出 0；类型检查与 Vite build 退出 0；后端 clean `AssistantConversationRepositoryTest` **7** + `AssistantConversationHttpTest` **19**，**0 failures/errors/skips**，退出 0；浏览器 API 替身 harness **5 场景 PASS**（含 103 条尾窗恢复及原键显式 retry），退出 0。
- scratch mutation baseline **45 tests PASS**；移除 retry key、尾窗、尾窗完整性、恢复对账关联、派生 watcher、loading 清理，共 **6 mutants** 均被具体行为断言杀死。没有把启动/编译失败计为 mutation 命中。
- 已有构建警告仍在：CSS `:deep` 和大 chunk；后端 H2/Flyway、Mockito/JDK 警告。本轮一次误在仓库根执行 npm test 得到 ENOENT/254，已改回 apps/web 运行；完整套件初轮 7 失败来自旧夹具未返回列表/未等待列表，已按真实成功回执补齐，未放宽门禁。
- 不宣告 R1 PASS；等待新独立复核。未 commit/push、未真实 Hermes 消费或部署；R2–R4 未动。

### R1 独立复核回执

- `deleg_40ff30af`：R1 PASS，仅限会话历史列表与安全恢复；未修改代码、未 commit/push、未调用真实 Hermes。
- 前端聚焦：6 文件 / 84 tests passed；前端全量：214 files / 1707 tests passed；均退出码 0。
- 后端：`AssistantConversationHttpTest` 19 + `AssistantConversationRepositoryTest` 7，0 failures/errors/skips，退出码 0。
- 构建、浏览器 API 替身 harness 5/5、`git diff --check` 均通过；浏览器验证包含 103 条消息尾窗恢复、原 requestId 显式重试且历史加载阶段无自动 POST。
- 对抗核验通过：actor/project/tenant 隔离、ADMIN own-only、消息 DTO 最小化、助手 turnId 可空、畸形/重复 requestId fail-closed、total 变化 fail-closed、异步项目/身份切换隔离、列表不触发 Hermes。
- 非阻断观察：历史会话选择器当前只展示最新 50 个会话；历史首次读取失败缺专门重试按钮。后续可补，但不阻断 R1 验收。
- R2 开始条件满足：R0 链路核对完成，R1 通过；下一轮只实现第一条业务旅程的后端因果接线与安全业务动作，不把 mock harness 计作真实 Hermes/Runner 成功。

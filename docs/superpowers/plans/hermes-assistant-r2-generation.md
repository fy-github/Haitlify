# R2 第一条业务旅程实施计划

状态：已获用户“继续剩下工作，先 plan 后实现”授权；R1 已独立复核 PASS。本计划只进入 R2 的第一段可验证增量，不把生成/执行/报告整体假设为已完成。

## 目标

把“项目助手的一条任务型对话”从普通文本提交推进到可审计的**生成任务受理与产物状态投影**，为后续确认→执行→报告建立真实服务端因果链。

首个任务类型固定为：`web_case_generation`。用户在对话中选择任务并提交需求、目标 URL、版本；服务端从登录主体和项目派生身份，受理 generation；只有生成任务已建立合法执行授权/MCP 端点时，才允许将本轮交给 Hermes。不能把自然语言回复或 202 受理当作草稿生成成功。

## 本增量不做

- 不实现执行、删除、报告接受，不新增绕过业务确认的 MCP 工具。
- 不允许前端发送 tenantId、actorId、spec、actionCode、targetRevision 的内部授权字段；公开任务请求只含 `taskType`、`requirementRef`、`requirementText`、`targetUrl`、`targetRevision`。
- 不把普通聊天每轮都强行变成 generation；无任务上下文的普通聊天保持现有行为。
- 不用手工 seed generation/binding、默认 profile、ping、mock 或模型文本冒充真实工具授权。
- 不在生产环境启用 Hermes/MCP；开关与实际命令需要后续经用户明确授权并用隔离环境验收。

## 先决源码接线

已核实：

1. `AssistantConversationService.submit` 当前在生成/binding 缺失时仍可进入无工具 Hermes 文本链，导致“看起来完成、没有草稿”的假成功风险。
2. `AssistantGenerationService.admit` 目前是独立 generation HTTP 入口，需抽出服务端身份派生的受理方法；生成记录必须与 conversation/message 建立持久关联，不能只靠 requestId 推断。
3. `AssistantConversationLeaseProvisioner` 只按 actor/project/requestId 查 generation 与 ACTIVE binding；缺失时不 arm 工具。任务轮必须对缺失工具 fail-closed。
4. `GenerationExecutionCoordinator` 当前不是 Spring Bean，也没有生产调用方；不能把接口或测试夹具当成真实隔离执行实现。
5. 执行单元池采用 stdio；stdio 的 resume/history 能力仍需与固定 Hermes 版本实测后接入，不能用 TCP 代码路径代替。

## 分阶段增量

### R2-A：任务受理和会话关联（本轮优先）

- 新增严格的会话任务端点或扩展 message 白名单，推荐：
  - `POST /api/assistant/conversations/{id}/generation-requests`
  - body 仅公开任务字段 + `requestId`；身份、project、tenant、actor 由会话派生。
- 服务端事务内校验会话本人/项目、任务字段、URL 安全策略和长度；以 `(conversationId, messageId/requestId)` 建立 generation link；重复 requestId 返回原任务，不新增记录。
- 受理前先写 generation/link；上游不可用时状态是 `WAITING_WORKER`/`FAILED`/`UNKNOWN`，不能返回生成成功。
- 返回仅含 generationId、conversationId、state、requestId、createdAt、reconcileRequired 等最小字段；不返回 token、stored session、MCP URL、内部 actor/tenant。
- `GET /api/assistant/conversations/{id}/generation-requests/{generationId}` 只允许会话本人读取，回读真实 generation 状态和关联 revision。
- 测试：跨 actor/project/tenant、未知会话、重复 requestId、畸形 URL/超长文本、后端受理失败、列表/读回无模型调用证明。

### R2-B：绑定和任务型 Hermes 派发（R2-A 通过后）

- 为 generation 建立真实 execution unit/binding；必须由现有安全服务和可信 adapter 完成 configure/readback/grant，缺失任何一步都记录明确失败并清理/隔离。
- `AssistantConversationLeaseProvisioner` 对任务轮强制 `MCP_TRACE_CONFIGURED`，不再吞掉 generation/binding 缺失并继续无工具派发。
- Hermes 事件、工具调用和草稿写入均从固定协议真实读回；MCP 草稿是独立产物，不等于已确认/已执行。
- 事件投影只展示已接收的结构化事实；不从自然语言解析可执行动作。

### R2-C：确认草稿和确定性执行（R2-B 通过后）

- 会话级确认端点仅接受 draftId，服务端验证 conversation→generation→draft provenance、actor、project、revision/digest，再调用现有确认服务。
- 会话级执行端点仅接受 runRequestId，服务端加载已确认草稿快照；不接受客户端 spec/action/target 覆盖。
- 从 `AssistantTaskService` 抽出“已确认草稿直接执行”路径，不能再次调用 Hermes 规划替换草稿；幂等派发和运行事实回读独立验证。

### R2-D：运行和报告卡片（R2-C 通过后）

- 返回真实 operation/runner 状态、断言、证据、等待用户、UNKNOWN、清理状态。
- 报告生成和接受只绑定具体 operation/draft revision，并进行会话归属校验；裸 operationId 不能成为授权依据。
- 前端卡片只接受后端白名单结构，展示任务状态来源和下一步确认，不把 assistant 文本当事实。

## 验证顺序

1. 对 R2-A 新端点先写真实 Spring MockMvc/H2 行为 RED，再实现最小事务/DTO。
2. 前端先写任务选择/确认状态的 RED；R2-A 通过后再接聊天卡片，不把快捷按钮直接当生成成功。
3. 目标测试 → 前端全量/type/build → 后端 clean 相关回归 → 浏览器 mock（仅契约/布局）→ 真实隔离 Hermes Gate（需授权）。
4. 真实 Gate 必须从对话任务端点开始，不得手工 seed generation/binding；记录 Hermes 版本、命令、工具序列、数据库事实和退出码。
5. 每个子阶段独立复核；R2-A 通过不等于 R2 完成。

## 阻断条件

- 没有真实 WorkerPoolGateway/provision/readback/cleanup 实现：R2-B 及以后保持 BLOCKED，不降级为无工具成功。
- Hermes stdio 固定版本不支持所需 session/event 能力：记录协议缺口，不能以 TCP 或测试替身宣称解决。
- 未获隔离环境/模型/测试资源授权：不消费真实模型，不修改开关，不报告“端到端通过”。

## R2-A 独立复核回执（首轮）

- `deleg_4c1c5eb6` 首轮独立复核判定 FAIL，仅发现一个阻断：顶层 JSON `null` body 在目标 Spring 配置下必须明确返回 400；复核者核对了代码与 19 suites / 225 tests。
- 已增加 `rejectsTopLevelJsonNullAsBadRequest` 行为测试，并在 controller 边界增加 null fail-closed 分支；目标测试退出码 0。Spring 当前也将该 body 解析为缺失并返回 400，不能只依赖框架默认，边界显式保留。
- 仍需第二轮独立复核后才能把 R2-A 标记 PASS；目标 MySQL、真实 Hermes/MCP、部署和 UI 任务卡片仍不在本阶段。

## R2-A 第二轮独立复核回执

- `deleg_f70461c9`：PASS，仅限 R2-A 后端受理/读回契约；未修改代码、未 commit，未调用真实 Hermes/MCP/MySQL/部署。
- 最终 clean 选择器：19 suites / 226 tests，0 failures / 0 errors / 0 skipped，退出码 0；同命令连续 3 次通过。顶层 null 单测 1/1 通过。
- 核验通过：严格白名单与类型/长度/URL、派生身份和跨界权限、重复/冲突幂等、同内容并发单生成、锁等待撤权、事务回滚、最小返回字段、无 Hermes/MCP 调用、V83 H2(MySQL 模式)迁移与约束。
- 首轮一次 exit 1 为既有 `AssistantConversationMcpConfigureTest` 的异步断言竞态；生产 diff 未触及该路径，单测随后 3/3 通过，R2-A 连续全量通过。该 flaky 风险另记，不用 R2-A 代码掩盖。
- R2-A 正式通过；R2-B 仍 BLOCKED，原因是当前没有真实 Spring `WorkerPoolGateway` provision/configure/readback/grant/cleanup 生产适配器，不能用测试接口或默认 UNKNOWN 实现冒充工具授权。

## R2-B 现场核对与阻断记录

- 已核对 `ExecutionUnitPool`/`ExecutionUnit`：它能创建私有 profile、启动独立 stdio Hermes 子进程、提供本单元 `GatewayMcpConfigurator` 和会话服务；这证明了“执行单元启动”代码存在，但不等于业务 generation 已分配、绑定、配置、读回并拿到真实授权。
- `ExecutionBindingService` 明确禁止外部 I/O，`GenerationExecutionCoordinator` 明确没有 Bean/生产 caller；`WorkerPoolGateway` 默认操作全部为 `UNKNOWN`。因此当前不存在可把 generation 安全推进为 `AUTHORIZED` 的生产适配器。
- `AssistantConversationLeaseProvisioner` 仍只在已有 ACTIVE binding 时铸租约；R2-A 的 generation 只有 `WAITING_WORKER`，没有生产路径调用 `registerUnit → allocate → configure/readback → issueGrant → acceptGrant` 并持久化审计状态。
- R2-B 不实现“用默认 UNKNOWN 继续派发”、测试桩适配器或直接调用 `ExecutionUnit` 私有句柄。下一份 R2-B 计划必须先定义真实 worker host adapter 的可信边界、outbox/状态机、configure/readback/cleanup 证据和失败补偿，再写代码。
- 在此阻断解除前，R2-A 的 WAITING_WORKER 是正确状态；不能把它改成生成完成、草稿可确认或工具已授权。

# HermesTuiGateway stdio resume/history slice

状态：第二轮独立复核仍 FAIL；候选已误入提交历史，合并检查点追加回滚 stdio resume/history 实现（保留备份分支）。不得宣称冷恢复通过；后续按真实协议重新设计并独立复核。

## 目标

- 按固定 Hermes 源码 `d923a5eb487a17c0a68801bba9ef0f56c81040a8` 的实际 TUI JSON-RPC 合约，实现 stdio `session.resume` 与 `session.history`。
- 严格区分 stored session id、live session id、状态、消息计数与消息数组；禁止用缺失/错误形状推断成功。
- 顶层 JSON-RPC `error` 保留结构化 `HermesGateway.UpstreamRpcError`，使 4001/4007 等恢复语义由调用方可判定。

## 非目标

- 原切片不修改会话服务；本轮修复扩展到恢复消费者的未知状态处理及相关契约，防止适配器方法通过但生产调用失败。仍不改数据库迁移、前端、审批/澄清或真实模型/Runner/worker 隔离；TCP 仅在共享契约兼容确需时最小调整。
- 不复制 TCP 实现字段；只采用固定 upstream handler 与当前 stdio caller 已证明需要的字段。

## 实施顺序（TDD）

1. 读取固定 upstream `methods_session.py`/相关 handler 与当前 Java consumers，记录真实成功/错误形状。
2. 增加真实 Java 子进程夹具的行为测试：严格 stored-id 回显与 live-id；合法 resume；合法 history 的 `count/messages` 原样返回；未知会话结构化错误；缺失/错误/不一致字段 fail-closed。
3. 在未改生产代码时运行新增目标测试并确认行为 RED（编译错误不计 RED）。
4. 以最小改动实现 stdio 方法及 JSON-RPC 错误解包，复用现有 pending/stdio exchange。
5. 串行运行针对性 HermesTuiGateway 测试及相关 runtime 回归，记录 tests/failures/errors/skips 与退出码。
6. 如运行固定 Linux upstream read-only 协议探针，只使用临时空 HOME、显式 Python/PYTHONPATH 与 scratch 目录；不调用模型、不改 profile，最终清理所有子进程与临时目录。

## 验收门

- `session.resume` 仅接受对象结果和有效身份。原“返回持久 ID 必须等于请求 ID”条件已被第二轮真实压缩链复现推翻：请求 ID 与解析到的 continuation/compression tip 必须分别记录，授权归属仍在宿主强制，不能任意接受另一个未经授权的会话。
- `session.history` 仅接受对象结果、非负有限整数 `count`、数组 `messages`，并保留原始消息节点与 live session id；错误/未知 live id 不转为空历史。
- 无修改范围外文件；无 commit；R2B 仍标记为未完成。
- 测试串行且真实启动 Java 使用的 Python/Node 子进程 fixture；不做真实模型调用。

## 首轮复核与修复顺序

独立复核 `deleg_5275c8d9` FAIL，复现文件在 scratch/review/upstream-exact-gateway.mjs 和 Probe.java。旧 9 项无模型探针只覆盖 create 后未持久化的同进程 resume，不能证明冷恢复或 Java 调用方可用性。

1. **先补行为 RED**：按 pin 自带契约及真实 handler 的冷恢复、reuse-live、deferred、unpersisted 回包分别建 fixture；用实际 HermesConversationService.adopt/submit 证明 cold/reuse-live 的已知 idle 能继续提交。保留错误身份、错误类型与畸形计数反例。不能给 fixture 添加上游没有的 stored_session_id/status/running 来迁就代码。
2. **身份和快照**：核对 resumed/stored_session_id/session_key 的实际含义；请求回显与压缩后的 tip 不混淆。只有可验证的请求身份才能接受，冲突或不可判定时拒绝。处理 messages_omitted/hydrating 的明确标记，不把合法延迟快照强行当完整历史；不盲目放宽 count 校验。
3. **三态运行状态**：已知空闲、已知运行、未知分别表达。未知立即分类为需对账，不启动 25ms resume 轮询，不推断为空闲。已知忙仅有界等待，禁止把普通状态字符串任意解释为空闲。
4. **并发和回收**：去掉 resume/history 覆盖等待阶段的方法锁，复用 exchange 现有写帧锁与 pending。用 latch/受控子进程证明 interrupt/close 不被恢复或历史读取的超时预算串行阻塞。
5. **脱敏与错误分类**：校验错误不拼接完整 result/messages/info；保持原始成功回包供授权内部消费，但异常对外只给安全固定原因。调用方区分客户端协议校验失败与明确上游 RPC 错误，不把 schema 错误说成上游没有错误码。
6. **验证**：串行 Hermes 传输 → runtime/conversation 回归；精确记录 skip（真实模型跳过不能作成功）。如 VM 上验证持久会话跨进程恢复，只可在临时空 HOME 使用真实源码的本地会话存储，不触及用户 profile/凭据，不发 prompt 或模型请求。探针必须连接实际 Java adapter/consumer，或明确标成只验证 upstream。
7. 候选冻结后新独立复核；当前 FAIL 不被之前测试绿覆盖。所有本轮修复与回执只写本计划，不改历史 PASS 的验收范围。

## 本轮修复回执（2026-12-04）

- 真实上游字段映射：固定 commit `d923a5eb487a17c0a68801bba9ef0f56c81040a8` 的 `methods_session._resume_response` 使用 `resumed`，`server._live_session_payload` 使用 `session_key`，`methods_session._resume_live_unpersisted` 使用 `stored_session_id`；`session.history` 使用 `{count,messages}`。测试资源 `upstream-exact-tui-gateway.mjs` 的注释保留上述 payload → handler 路径。
- stdio 修复：resume 接受三种上游持久身份字段但要求所有同时出现的字段一致并严格等于请求 stored id；冷/复用/未持久化/延迟快照分别覆盖；合法 `messages_omitted`/`hydrating` 不强制 `messages.size == message_count`；缺失 liveness 设为未知/忙，不推断空闲；resume/history 等待阶段不持有方法级 monitor；异常消息不再拼接完整 result/error JSON。
- consumer 修复：`HermesConversationService` 只接受完整且已知的 `idle` 才提交；`working/starting/streaming/resuming/waiting` 和未知状态均 fail-closed；未知状态不启动 25ms 轮询。错误分类继续只读结构化顶层整数 code。
- 实际 consumer 夹具：`HermesConversationServiceStdioTest` 通过真实 `HermesTuiGateway` 启动 Node 子进程，覆盖 cold/reuse-live/unpersisted/deferred/unknown-status；未调用模型、profile 或 Worker。

## 本轮验证

- `./mvnw -Dtest=HermesTuiGatewayRpcTest,HermesConversationServiceStdioTest,HermesConversationServiceTest clean test`：rc=0；54 tests, 0 failures, 0 errors, 0 skipped。
- `./mvnw -Dtest=HermesTuiGatewayRpcTest,HermesConversationServiceStdioTest,HermesConversationServiceTest,HermesTcpGatewayResumeTest,HermesTcpGatewayTest clean test`：rc=0；110 tests, 0 failures, 0 errors, 0 skipped。
- `./mvnw -Dtest=HermesAssistantRuntimeTest,AssistantConversationHttpTest,AssistantConversationGatewayDownTest,HermesConversationServiceTest clean test`：rc=0；85 tests, 0 failures, 0 errors, 0 skipped。
- 首次新增测试先经历了编译错误（缺失 `TimeUnit` import），随后以行为断言 RED；修复后 clean focused suite GREEN。未运行真实模型、VM resume、Worker/deployment 或完整全仓库验收。

状态：当前 stdio bounded slice 的 focused/runtime 回归为绿；R2B/R2 仍未完成，等待新独立复核。

## 第二轮独立复核（权威当前结论：FAIL）

- `deleg_68679be0` 在固定 pin 上运行真实 stdio Gateway → Java adapter/consumer，无模型请求，复现了压缩父 ID 恢复到 child tip 时被等值断言拒绝，以及 count=3/messages=2 的 hidden 行投影被拒绝。证据目录：scratch/review-20261204。
- 不再将 resumed 视为一定是原请求回显；它可为解析后的 tip。history count 是持久记录口径，messages 是显示投影口径，不可强制相等。
- UNKNOWN liveness 立即失败、interrupt/close 不串行阻塞已复核通过；本地 schema 错误仍被误描述为上游无错误码，待纠正。
- unknown-status 测试夹具缺少对应分支，实际 -32601 也满足泛化“对账”断言；该测试不构成状态分类证据。后续必须断言实际分支命中、RPC 次数、明确失败分类及零 prompt。
- 独立 clean 专项 54 tests / 0 failures/errors/skips，rc=0，但上述生产复现为 FAIL；不以测试绿覆盖真实反例。
- 按整体计划的复核止损约定，停止继续试补字段。先完成官方运行时复用路线核对；若保留 Java 路径，再设计 requested/resolved 双标识传播、账本归属及显示投影计数，覆盖 stdio/TCP 共用消费者，不能只删掉安全检查。
- 本切片未通过，不部署、不提交、不推送。它不作为单用户、无重启的首个真实只读任务先决条件；原始业务闭环验收范围不缩减。

## 合并检查点处理（历史回执不改写）

曾误将上述 FAIL 候选随只读查询分支提交、推送。合并前以追加回滚提交移除 stdio `resume/history` 覆写及其专用夹具，保留备份分支 `backup/hermes-stdio-resume-fail` 供重新设计；`HermesTuiGateway` 恢复接口默认的 `UnsupportedOperationException`，不静默新建会话。TCP 查询链路和已复核的真实单轮查询不随之撤销。此处理只使合并检查点不携带未通过的 stdio 恢复能力，不代表冷恢复验收通过；后续需按第 67 行要求重新设计 requested/resolved 标识和历史投影，并重新独立复核。

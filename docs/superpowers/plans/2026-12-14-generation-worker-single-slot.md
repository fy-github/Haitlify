# 生成 Worker 单槽真实闭环计划

状态：实施中。Phase A 已提交；当前按授权实施 Phase B 的 lease/reclaim 与 dispatcher 前置契约。不宣称真实 Worker、模型、MCP、容器隔离或生产就绪。

## 目标

把当前：

```text
POST generation-requests → assistant_generations = WAITING_WORKER
```

推进到可安全接入 Worker 的任务账本：

```text
WAITING_WORKER → CLAIMED/RUNNING → COMPLETED|FAILED|UNKNOWN
```

本轮先实现平台侧生产者→消费者契约和无模型负向边界，真实 Worker 接入必须等 H1 主机 Gate 通过后再开关放行。

## 链路与责任

1. 页面 `GenerationRequestForm` 提交 `POST /api/assistant/conversations/{conversationId}/generation-requests`。
2. `AssistantConversationGenerationService` 校验用户、项目、租户和 URL，持久化加密需求快照及公开 request link。
3. 新任务轮账本必须绑定 `generation_id + actor_id + project_id + tenant_id`，不能复用普通聊天消息轮，也不能把公开 requestId 当内部 generation requestId。
4. Dispatcher 只能领取 `WAITING_WORKER` 且无活动 attempt 的 generation；领取必须数据库原子化，重复领取返回已有 attempt 或明确不可用。
5. 未有真实 binding、唯一 grant、双 edge 激活读回前，不发送 Hermes，不创建草稿，不返回成功。
6. 真实 Worker 完成后只能凭同一 generation 的 MCP `draft_create` 和不可变 revision 读回进入 `COMPLETED`；模型文本不是成功依据。

## 分阶段交付

### Phase A：任务轮账本与负向边界

- 读清现有 `assistant_generations`、`assistant_generation_executions`、binding/grant/revision 表及服务调用关系。
- 用 RED 测试固定：普通消息端点不能伪造 generation 完成；没有授权 binding 时不得创建 execution、grant 或 draft；越权、重复领取、未知 generation 失败可读。
- 新增最小任务轮/attempt 状态和唯一约束，保留 `WAITING_WORKER` 的真实语义。
- 实现只读 dispatcher seam 或显式 disabled adapter；默认开关关闭，不创建容器、不调用模型。
- 通过后端目标测试、全量测试和数据库回读。

### Phase B：H1 真实单槽运行时（后续）

- 仅在 Linux 固定运行时上执行；先核对镜像 arm64 digest、磁盘、Python/glibc/subprocess 审计元组。
- 实现 host adapter：资源清单、prepare/readback、唯一 grant、activate/readback、revoke、逐项删除后读回。
- 不挂 Docker socket 到 platform，不把 capability/token 放进 worker 环境、日志或回执。
- 任一 ACK 丢失、身份不一致、超时或清理不确定均进入 `UNKNOWN/QUARANTINED`，禁止复用 slot。

### Phase B 前置切片：dispatch lease/reclaim（本轮）

- 为 `CLAIMED` intent 增加不可变 `lease_id` 和 `lease_expires_at`，claim 返回完整 lease 句柄；不把 owner 字符串当作 fencing token。
- dispatcher claim 前只回收已过期的 `CLAIMED` intent；回收清除 owner/claim 时间/lease 字段并回到 `PENDING`，不改变 generation 的 `WAITING_WORKER` 状态。
- claim 与 reclaim 均在数据库事务内完成；claim 只写 dispatch intent，不创建 execution、binding、grant，不调用 worker、Docker、Hermes、MCP、模型或网络。
- 通过目标测试验证：lease 字段持久化、未过期 lease 不可重复领取、过期 lease 可被下一 owner 接管、回收不触碰其他 generation，默认开关仍关闭。
- 本切片不实现 lease heartbeat、execution binding、grant、worker 启动、物理清理或最终状态写回；这些仍属于后续 H1 runtime gate。

### Phase C：真实模型/MCP 生成

- Worker 只访问固定 MCP edge，工具白名单为 `generation_context`、`draft_create`、`draft_get`。
- 真实模型调用产生草稿并读回不可变 revision；失败、空工具集、模型文本无草稿均不能完成。
- UI 显示 `WAITING_WORKER/RUNNING/COMPLETED/FAILED/UNKNOWN` 的权威状态。

## 验收门

- A：目标后端测试通过；后端全量测试通过；无模型调用、无 Docker side effect；数据库状态可读回。
- B：固定 Linux 运行时全量 lifecycle 测试通过；单槽资源、网络、双 edge、grant 和清理均有真实读回。
- C：真实浏览器提交 → 202 → Worker → MCP 草稿 → 状态完成；再验证空参、越权、重复、取消、超时、UNKNOWN、清理失败。
- 任何未执行门记为 `NOT_RUN/BLOCKED`，不以健康容器、mock、历史记录或 `SUBMITTED` 代替。

## 停止条件与回滚

- 若生产者/消费者字段无法对齐，先停在契约评审，不写适配层猜测。
- 若 H1 环境不满足固定运行时，保持 `WAITING_WORKER`，不改门禁、不借用既有 query-gate 容器。
- 若清理不能证明资源消失，进入 quarantine，不复用、不删除旧证据。
- Phase A 回滚：只回滚本阶段代码和迁移；保留已有 admission 表和历史证据；不得删除用户生成记录。

## 本轮交付记录

- 计划文件：本文件。
- 起点：`feat/assistant-h1-runtime-preflight`，工作树在实施前已确认干净。
- 已完成 Phase A 的第一条垂直切片，已在本地提交 `cc03a2060457c5cfa2ff9e8dfabdb1e48a484e5c`，未推送：
  - `V85__assistant_generation_dispatch_intents.sql` 建立带身份快照、状态约束和唯一 `generation_id` 的 durable intent ledger。
  - generation admission 在同一数据库事务中写入 `PENDING` intent；重复 admission 仍只读原 receipt，不新增 intent。
  - `GenerationDispatchService` 在显式 feature flag 下只做原子 `PENDING -> CLAIMED` ledger claim；不创建 execution/binding/grant，不调用 Hermes、模型、MCP、Docker。
  - 目标 HTTP 测试通过；后端全量测试通过：1072 tests / 0 failures / 0 errors / 11 skipped，`BUILD SUCCESS`，退出码 0。
- 独立复核结论：PASS，无阻断性缺陷。复核确认事务边界、重复领取防护、状态语义、默认开关和无外部副作用成立。
- 复核保留的非阻断风险：真实 MySQL 并发尚未执行；intent 插入失败回滚和默认关闭时 Bean 不存在尚未有专门测试；`CLAIMED` 尚无 lease/reclaim；旧版 `POST /api/assistant/generations` 入口尚未纳入本账本。
- 后续测试收紧：claim 专项测试不再批量修改其他 `PENDING` intent；新增 owner-aware `claim(generationId, ownerId)`，仅对当前 generation 做重复领取断言，避免共享 H2 队列污染。
- 第三轮独立复核结论：PASS，无阻断性问题。复核确认 owner-aware claim 只更新 intent、重复领取被拒、`WAITING_WORKER` 保持不变，测试不再批量污染其他 intent。
- 最新候选验收证据：目标测试 52/52、后端全量 1072/0/0/11，均退出码 0；`git diff --check` 退出码 0。
- Phase B 前置切片当前实现：V86 增加 `lease_id`/`lease_expires_at`，服务在同一事务中先 reclaim 过期 claim，再领取 `PENDING` intent；claim 返回完整 lease 句柄，reclaim 只清理对应过期 intent，不触碰 generation 状态。目标类最新证据：57/57，0 failures，0 errors，0 skipped，退出码 0；后端全量 clean test：1077/0/0/11，`BUILD SUCCESS`，退出码 0。
- Phase B 前置切片通过的范围仅限 durable intent lease/reclaim 与 dispatcher 前置契约；这不等于真实 Worker、H1 隔离运行时、binding/grant/readback、物理清理或生成业务闭环通过。V86 尚未在真实 MySQL 上运行，真实并发锁语义仍未验证。
- 不推送、不合并；每阶段单独提交，提交前报告文件、测试、退出码和剩余 Gate。

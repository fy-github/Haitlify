# R2-A：任务受理与持久会话来源链交接

## 实现范围

只新增以下会话端点（仍受 `app.assistant.conversation.enabled` 开关控制）：

- `POST /api/assistant/conversations/{conversationId}/generation-requests`：202 是已持久受理，**不是生成完成**。
- `GET /api/assistant/conversations/{conversationId}/generation-requests/{generationId}`：读取真实 generation 状态。

请求体严格只有 `requestId/taskType/requirementRef/requirementText/targetUrl/targetRevision`。任务类型仅 `web_case_generation`；沿用 `GenerationTargetPolicy`，不做 DNS/网络调用，URL 受理不等于网络授权。字段长度分别为 64、固定枚举、512、65536、2048、128；拒绝空白、错误类型、身份/spec/工具等未知字段。

返回白名单为 `generationId/conversationId/state/requestId/createdAt/reconcileRequired/targetRevision`。初次状态 `WAITING_WORKER`，不创建 binding、不派发 Hermes/MCP、不执行、不报告。普通文本会话链保持不变；未接 UI，不能用旧手动 JSON 页面冒充任务入口。

## 数据与并发

- 新增 V83 `assistant_conversation_generation_requests`；没有改写任何既有 migration。
- 使用独立规范化请求账本，而不是伪造一条 `COMPLETED` 或 `SUBMITTED` 文本消息。来源链是 conversation → `(conversation_id, request_id)` 请求记录 → generation，双向外键约束、generation 唯一关联。
- generation 仍使用既有加密快照及六字段格式（兼容 `GenerationDraftTools` 的严格快照校验）。外部 requestId 只在会话请求账本中；generation 内部 request_id 使用服务端随机 generation UUID，因此既有 actor/project 唯一约束不阻止不同会话复用外部 requestId。
- 一个 READ_COMMITTED 数据库事务持有 conversation 行锁，完成身份/授权检查、generation + provenance 写入及读回，commit 完成后才返回。所有写失败回滚，不返回 SQL/密钥/内部细节。
- 等待行锁后重新解析登录主体；用户、项目、租户与成员关系现存行加锁持有到提交，避免等待期间撤权使用旧 actor 快照。并发死锁/数据库异常统一 503，不宣称已成功；相同键可安全重试。
- 同一会话相同请求内容重复提交，返回**原受理回执**；内容变化 409。`admission_state` 单独保存原受理状态，GET 才反映最新 generation 状态（UNKNOWN 时 reconcileRequired=true）。没有进程内幂等缓存。
- 代码核实：现有 `AssistantGenerationService` 直接 JDBC 操作，并不存在单独的 AssistantGenerationRepository；本次没有臆造调用该类，也没有改变旧 `/api/assistant/generations` 的身份字段契约。

## 实际验证

- 初始行为 RED：1 tests / 1 failure / 0 errors / 0 skipped，202 期望实际 404。
- 精确回放 RED：1/1/0/0，重复 POST 错误返回最新 UNKNOWN 而不是初始回执；修复后通过。
- 锁等待撤权 RED：期望 401 实际 202；修复为锁后重查。首次组合跑另有一项测试夹具约束误命中其他测试历史记录，已将故障注入约束限定本测试 conversation 后重跑。
- 最终后端（JDK21，串行 clean 生命周期）：
  `mvn -q clean test '-Dtest=AssistantConversation*Test,AssistantGeneration*Test,GenerationDraftToolsTest,GenerationTargetPolicyTest'`
  **19 suites，225 tests / 0 failures / 0 errors / 0 skipped，exit 0**。其中新测试 47 个；`GenerationTargetPolicyTest` 没有对应独立类，URL 策略覆盖在 HTTP 与既有 generation 用例中。
- 新测试包含真实 Spring MockMvc/H2、跨用户/项目/租户、实时撤权、锁等待撤权、同键并发与异内容竞争、原回执/最新状态区分、字段边界、畸形 URL、缺失加密密钥、请求账本写入失败后的整事务回滚、无 Hermes TCP 连接/submit 证明。
- 隔离 scratch 副本 unmutated baseline：47/0/0/0，exit 0。6 个独立 mutant（URL 策略、原回执、payload 冲突、锁后 actor 重查、加密 fail-closed、长度限制）全部出现预期行为断言失败；无编译/启动错误冒充 mutation kill。
- 前端 `npm test -- --run`：214 files / 1707 tests 全通过，exit 0。
- 前端 `npm run build`：vue-tsc + Vite 通过，exit 0；仍有 `:deep` CSS 与大 chunk 警告，不属于本次后端变更。
- `git diff --check`：通过。没有 commit/push；原有未提交工作未改动。

日志在 `/Users/lify/.hermes/cache/scratch/r2a-*.log`。过程中一轮 testCompile 因新增 AfterAll 缺 IOException 声明失败、一次 Spring 测试夹具使用不存在的 transport 导致启动失败；均修正夹具后完整 clean 重跑，不计作产品 RED 或通过证据。

## 未关闭的 Gate

- **需要父代理独立复核；本交接不是独立 PASS。**
- H2 事务并发通过不等于目标 MySQL 的真实环境 Gate；未运行 MySQL/deploy/真实 Hermes。
- R2-B 及以后 BLOCKED：没有在此实现真实 provision/configure/readback/grant/cleanup；没有生成→MCP 派发、草稿确认、执行或报告。
- 未接 UI 任务卡片，因此前端只有既有回归验证，没有声称任务型浏览器闭环成功。

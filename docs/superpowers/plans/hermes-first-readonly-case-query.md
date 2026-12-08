# 首条真实助手任务：查询项目接口用例

状态：用户已授权按调整路线继续，且允许使用 UTM Linux 与 Magpie 代理进行真实验证。先本计划，再代码。历史 stdio 恢复候选仍 FAIL，不在此声称修复。

## 唯一交付场景

在现有右侧助手选定测试项目后输入“查询登录相关测试用例”，真实 Hermes 调用 `query_interface_cases`，工具从平台 `interface_cases` 读取该项目记录，聊天显示回复及可核对的结构化结果。不是直接请求模型猜结果，不用伪造工具回执或界面夹具冒充实际查询。

## 已核对的生产路径

- `CaseLibraryService.list`、`InterfaceCaseRepository` 已直接读 interface_cases，但该调用未显式检查项目成员；不能把裸 projectId 查询直接作为模型工具。
- `AssistantConversationAccess` 已有登录用户/active 项目/租户/成员校验。
- `HermesTuiGateway` create/submit/events 可作为首个新会话的协议路径；resume/history 候选未通过，首版查询不依赖它。
- `McpEndpoint`、`McpLeaseRegistry` 的授权目前硬绑定 generation/worker。不能将读查询伪装成 generation grant，不能在原写工具授权中放宽或加入兜底。
- 固定 Hermes v0.22.2 未导出新版 gateway-client；复用现有 Java 协议接入与 Hermes 原生工具循环。暂不新增另一套桥接服务或复制 Desktop 前端。

## 最小实现

1. **只读查询能力**：服务端绑定 actor/tenant/project/conversation，工具参数仅 keyword/limit。查询模块、标题、case_id，返回 libraryId/caseId/title/module 等最小展示字段；不返回 row_json/metadata_json、请求头、凭据、脚本正文。限长、限量、稳定顺序；精确 total/items/truncated。
2. **专用只读授权**：opaque、短 TTL、可撤销、容量有限的会话/轮次 read capability。每次工具调用重新验证 scope active 与成员关系。它不是 generation grant，不能访问 draft_create、执行、删除等工具。配置默认关闭。不得把原写路径 grant 校验改成可选。
3. **协议复用**：先查现有 MCP parser/会话处理的实际可复用边界。可最小抽取协议处理与工具目录/授权策略分离，必须对原 generation MCP 全量回归。不得复制一份大协议服务器、注册公开无鉴权工具或通过 Cookie/Origin 绕过机器入口。无法小范围复用时先回报具体冲突，不另做通用框架。
4. **对话生产接线**：当前会话身份派生只读 scope → 准备工具配置并读回 → 提交给真实 Hermes → 消费实际工具结果/终态 → 回读数据库核对。缺配置/授权时明确不可用，不退回无工具回答后显示查询完成。短 TTL 授权使用完撤销；失败路径也清理。模型只见固定工具，不拿浏览器登录 Cookie。
5. **限制明确**：首版只验证新建、当前进程会话；已有 stored-only 会话不得隐式 resume 或新建冒充续接。跨重启显示需新建会话。当前仅单测试用户/项目专用环境，不声称多租户生产隔离。
6. **界面**：沿用右侧助手和项目选择；任务菜单增加明确“查询接口用例”。结果来自工具的结构化事实，显示记录数量、截断与空结果；不是解析模型自由文本生成成功卡片。保持普通聊天和已有任务受理兼容，不恢复手工 JSON 配置页。

## 实施与验证

- 行为 RED：真实 Spring/DB 查询、权限与撤权、越项目参数被拒绝、未知/写工具拒绝、TTL/并发/清理、空结果/特殊搜索词/返回量。
- 接线测试必须经过实际 mounted endpoint 与 adapter，不能只测新的内部 service。原 MCP grant/lease/session/security 回归必须通过。
- 前端目标→全量/type/build→后端 clean相关→浏览器，串行执行，精确计数/退出码；真实 Gate 单列。
- 真实 Gate：专用本地/UTM平台测试实例、真实数据库记录、实际 Hermes、已验证 Magpie stream。只查询用户授权的测试数据；若是新建验收记录必须标明测试数据并通过平台正式入口写入，不冒充已有业务数据。不得拿替身 HTTP 作为验收。
- 密钥由父代理从授权 Magpie caller 配置在内存读取并安全传递，禁止子任务读取个人凭据，不落代码/Git/报告。代理可达性与短文本成功只是前置。
- 实际运行前确认平台地址、认证与测试项目；不能找到时报告具体缺口，而不是改用直接 SQL/手工 seed 冒充 UI 工具链。
- 独立复核沿 UI→Hermes→工具→数据库事实，不再以协议单测全绿代替业务成功。

## 本切片的精确设计决策

- 查询 MCP 使用独立的 `/mcp-query/{opaqueCapability}` 机器面与独立内存 capability registry；不复用 generation grant、`McpLeaseRegistry` 或原 `/mcp` 工具目录。
- Hermes 仍复用既有对话网关与配置器。提交前按会话的服务端 `QUERY_CASES` 模式配置唯一 MCP URL，并在配置成功/失败、终态与异常路径清理；generation 模式走原路径不变。
- query capability 只保存 actor/tenant/project/conversation/request scope 与短 TTL；工具调用通过数据库重新检查用户、租户、项目及成员关系，再从 `interface_cases` 生成安全 projection。工具参数只有 `keyword`、`limit`。
- 工具结果写入受 scope 绑定的结构化记录，助手消息只额外暴露安全 `toolResult` projection，前端按字段渲染结果卡，不从模型 prose 解析结果。
- `QUERY_CASES` 仅允许新建/当前进程会话；不为 stored-only/resume 增加查询恢复语义。

## 不做

不扩建 Worker 池、不修改失败恢复逻辑、不执行用例、不生成草稿、不修改/删除用例、不提交推送、不改 Magpie 配置或 VM 网络。不以本切片完成替代原平台功能全覆盖目标。

## 首轮独立复核回执：FAIL

`deleg_413cd71e` 独立复核判定 FAIL；复核期间未修改代码、未连接真实模型/平台。协议与旧回归通过不能替代新增 query vertical slice 的验收。

阻断问题及修复顺序：

1. execution-unit 启用时 `AssistantConversationConfiguration` 没有注入 query provisioner/service，查询模式在实际部署形态不可用；补真实装配测试，不能只覆盖单进程配置。
2. 前端一次查询后 `QUERY_CASES` 残留，下一条普通消息仍带 task；发送成功/失败/新会话/上下文切换均需清除或显式设置模式。
3. MCP 非法 query 参数被 endpoint 总 catch 转成 HTTP 503；按 JSON-RPC 方法处理，参数错误返回 `-32602`，授权失效/服务器故障保持各自语义。
4. 每次工具调用重新校验 actor 角色，角色降级为 VIEWER 后原 capability 必须拒绝；保留 active 用户、租户、项目和成员校验。
5. 网关配置/读回失败后当前仍继续 dispatch；配置失败必须在 prompt 前 fail-closed，零 Hermes wire 副作用，并清理 capability。
6. query result 内存缓存没有 TTL/容量/终态清理，也未保证工具事实先于模型文本持久化；补生命周期和失败清理，必要时使用 V84 记录作为权威回读。
7. 前端对 toolResultJson 只校验字符串，损坏/未知结构仍展示结果标题；增加严格白名单 schema 校验，损坏结果显示明确不可用状态，不渲染成功卡。
8. query TTL 配置脱节：provisioner 接收的 conversation query TTL 未实际控制 registry；统一单一配置来源并加配置边界测试。

修复仍保持范围：只读 query、无 Worker/恢复/执行/写入扩展。修复后重新独立复核；在新一轮 PASS 前不得连接真实平台或模型验收。

## FAIL 修复候选回执（待独立复核）

实现者报告已修复首轮发现：execution-unit/单进程装配、QUERY_CASES 生命周期、MCP `-32602` 参数错误和授权失效语义、每次角色校验、网关配置失败零 dispatch、结果有界缓存与 V84 持久事实、前端 toolResultJson 严格 schema、统一 query TTL 配置。

实现者验证：后端 query/assembly 27 tests、后端 clean 1077 tests（11 skipped）、前端定向 38 tests、前端全量 214 files/1711 tests、构建和 diff check 均通过。以上不等于切片通过；未运行真实模型、provider、平台实例或业务 Gate，等待独立复核。

## 第二轮独立复核回执：FAIL

`deleg_c40f6059` 在未修改工作树上复核，判定 FAIL。已通过 execution-unit 装配、真实 mounted MCP、Cookie/Origin、`-32602`、角色降级、终态撤销、缓存/TTL、V84 事实先落库等检查；真实 Gate 仍未运行。

待修复的三个阻断：

1. `QUERY_CASES` 在切换历史会话后仍残留；未发送查询后切换会话再发普通消息仍带 task，普通快捷任务也只改输入未清模式。
2. 前端结果 schema 边界仍放行 `limit=51`、keyword 201 字符及 `total/items/limit/truncated` 不一致，实际渲染条目而不是不可用状态。
3. query configure 的 `Error` 出口只释放 permit/unit，未撤销 capability；需让所有 Throwable/不可恢复出口都完成 capability 清理，同时不吞掉 JVM 致命错误语义。

本轮实现与验证（等待新的独立复核）：

- `useAssistantConversation` 在历史切换、普通输入/快捷输入、new/context reset 后清除 `QUERY_CASES`；`AssistantChatView` 增加 mounted 回归，确认历史查询后普通消息 payload 不带 task。
- `AssistantChatView` 严格拒绝 keyword>200、limit>50、总数/条数/截断标志不一致、重复 libraryId/caseId 或未知字段；损坏结果只显示不可用，不渲染条目。
- `AssistantConversationService` 对 query configure 的失败与 `Error` 出口统一撤销 capability；`Error` 仍原样上抛，配置异常不 dispatch。增加 `failWithError` 注册表为 0、wire dispatch 为 0 的行为测试。
- 定向前端：51 tests passed；前端全量：214 files / 1715 tests passed；build passed；`git diff --check` passed。
- 定向后端 query/configure：通过；后端 `./mvnw clean test -q`：1078 tests，0 failures，0 errors，11 skipped，退出码 0。未运行真实模型/provider/platform Gate，未提交/推送。

以上修复仍待第三轮独立复核；实现者自报的绿灯不构成切片 PASS。

## 第三轮独立复核回执：PASS（仅代码/协议切片）

`deleg_2b61557e` 在冻结工作树上独立复核通过：

- 前端定向 3 files / 51 tests；前端全量 214 files / 1715 tests；构建通过。
- 后端 query/assembly/configure 定向 44 tests；后端 clean 全量 1078 tests，0 failures/errors，11 skipped；`git diff --check` 通过。
- 已验证 QUERY_CASES 清理、toolResult schema 边界、Error capability 撤销与零 dispatch、execution-unit 装配、统一 TTL、独立 MCP 路由/授权、普通聊天与 generation 路径不回归。
- 一次既有 `App.templateGap` 全量测试超时，单独重跑通过，随后全量重跑通过；不计为本切片产品失败，但保留该既有波动。
- 本切片 PASS 仅表示代码/协议/装配/回归范围；真实模型、provider、Haitlify 实例、数据库业务记录和真实 Hermes→MCP 查询 Gate 仍未执行，不得宣称真实业务任务已完成。
- 下一 Gate：启动隔离 Haitlify 测试实例，准备明确标记的接口用例测试数据，登录真实用户，从右侧助手发起查询，核对 Hermes 工具调用、MCP capability、数据库事实和 UI 结构化结果；失败则按真实证据修复，不用替身替代。


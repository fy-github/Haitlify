# Haitlify Hermes 项目助手对话接入计划

**状态：实施中；Slice 1 与 Slice 2a 独立复评 PASS，整体计划未完成。**

## 目标

将当前 `/assistant` 的配置/手工 JSON 调试入口改为参考截图所示的项目助手：以对话为主入口，支持快捷任务、流式/轮询状态投影、业务确认卡片，并与中间业务工作区联动。Hermes 负责多轮理解、规划、工具选择和澄清；Haitlify 负责身份、项目权限、业务确认、确定性执行、证据和审计。

## 不做

- 不在前端暴露 tenantId、actorId、Agent、阶段、JSON spec 或 Hermes 管理凭据。
- 不在 Haitlify Bridge 内重新实现模型规划循环。
- 不把 Hermes 最终回复当作测试执行成功；执行事实仍来自 Runner/平台业务回读。
- 不嵌入 Hermes Desktop/Dashboard，不让浏览器直连 Hermes。
- 不在本轮改动旧归档设计文档、数据库迁移或生产部署配置。

## 目标架构

```text
Haitlify Vue：平台导航 + 当前业务工作区 + 项目助手面板
        ↓ /api/assistant/conversations（Haitlify 登录态）
Haitlify Assistant Conversation API
        ↓ TUI Gateway JSON-RPC（服务端）
Hermes Agent
        ↓ 受控业务工具/MCP
Haitlify 业务服务、Runner、报告与审计
```

## 分阶段实施

### Slice 1：聊天入口垂直闭环（本轮）

1. 新增前端 `assistantConversationRepository`：创建会话、发送消息、分页读取消息；所有身份由后端派生，请求只发送 requestId、projectId、title/text。
2. 新增 `useAssistantConversation`：管理项目上下文、会话 ID、消息列表、发送中/失败/未知状态和刷新；请求完成后只发布仍属于当前项目/会话的结果。
3. 新增 `AssistantChatView`：
   - 项目选择使用已登录用户可见项目；
   - 顶部显示当前项目和“新建对话”；
   - 初始状态显示快捷任务按钮；
   - 对话消息区显示用户消息、助手消息、等待/失败/UNKNOWN 状态；
   - 输入框发送自然语言；
   - 不显示内部 ID、JSON、租户/操作人字段；
   - 以 `role=status/alert` 呈现发送状态和错误。
4. 将 `/assistant` 路由切换到 `AssistantChatView`，旧 `AssistantChainView` 暂不删除，避免本轮扩大到后端链路删除。
5. 添加前端仓库、组合式状态和页面测试，覆盖项目上下文、快捷任务、真实 API payload、消息渲染、重复发送门禁、失败/UNKNOWN 状态。

### Slice 2：参考图式工作区联动

1. 将助手作为当前平台工作区右侧可折叠面板，而不是独立配置页。
2. 增加助手消息中的 action/workflow 卡片协议，由后端返回结构化展示元数据；普通文本不通过关键词推断动作。
3. 增加 `open-workspace`、`show-case`、`show-run`、`show-report` 等宿主事件，并由 AppRouteView/工作区实际状态承接。
4. 增加会话列表和新增对话，保持项目隔离。

### Slice 3：业务工具与确认闭环

1. 将用例查询、需求读取、草稿保存等工具暴露为版本化、最小权限的 Hermes MCP 工具。
2. 对生成草稿、脚本保存、执行、删除、报告确认分别使用 Haitlify 业务确认，不混用 Hermes approval。
3. 增加工具进度、澄清请求和确认卡片的结构化事件投影。
4. 以真实 Runner、证据和报告回读验证闭环，不以模型回复替代事实。

### Slice 4：协议与隔离验收

1. 固定 Hermes 版本/协议契约，实测 session、prompt、事件、resume、interrupt、approval/clarify。
2. 验证用户×项目隔离、MCP 授权、会话恢复、幂等和 UNKNOWN 对账。
3. 完成真实模型 + 业务工具 + Runner 的端到端验收。

## 本轮验收标准

- `/assistant` 页面是聊天入口，不再出现“手工 JSON 调试”“新建草稿”“确认/执行/生成报告”等配置调试表单。
- 发送首条消息前必须选择有效项目；请求体不包含 actorId/tenantId，项目身份只来自已登录上下文/选中项目。
- 新建会话、发送消息、读取消息均调用现有 `/api/assistant/conversations` API；HTTP 202 只显示“已提交/处理中”，不显示“执行成功”。
- 发送失败、服务不可用、UNKNOWN 均有明确可见状态，且不自动重复提交同一 requestId。
- 项目切换会清空旧会话显示并阻止旧异步结果污染新项目。
- 现有相关前端测试、`vue-tsc --noEmit` 和生产构建通过；后端现有相关测试不回归。

## 验证顺序

1. 新增测试先运行并确认 RED。
2. 实现仓库与状态层，运行目标测试 GREEN。
3. 实现页面并运行页面测试 GREEN。
4. 运行前端类型检查与构建。
5. 运行后端 Assistant conversation 相关 Maven 测试；若全量失败，报告准确失败数量、退出码和剩余风险。

## 已知剩余风险

- 当前 Hermes 事件在后端消息账本中主要投影为消息文本；Slice 2/3 仍需结构化工具事件和工作区动作协议。
- 当前 `/assistant` 是独立页面，参考图的右侧常驻面板将在 Slice 2 实现。
- 后端对话开关默认关闭；本轮不擅自修改部署配置，真实环境接通需要单独启用并验证 Hermes command/profile。

## 源码核对更正与阶段证据

- 不能把 `HermesGateway` 接口声明视为所有传输均已实现：当前 `HermesTuiGateway` stdio 实现缺少 resume/history 覆盖及 approval/clarify 回包处理；TCP 实现与 stdio 的能力必须分别验收。Slice 1 不承诺流式输出、工具进度或审批闭环。
- `GenerationDraftTools` 的类注释已滞后：`McpToolCatalog` 已声明 generation_context/draft_create/draft_get；是否接入运行中的 Hermes、绑定有效授权并产生真实草稿仍是独立 Gate，不能凭注释断言“没有 MCP”。
- 首版所有平台功能接入仍是目标；Slice 1 的快捷任务仅填充输入，不代表对应业务能力已上线。聊天页面完成不能替代右侧常驻助手、工作区联动与完整业务闭环验收。
- 当前新增仓库测试经历行为 RED→GREEN（畸形创建回执、错误会话、503 UNKNOWN 回执和不一致历史），17 条通过、退出码 0。最初缺模块属于装载失败，URL 前缀误断言属于测试环境问题，均不计作行为 RED。
- 后端基线：`./mvnw -q clean test -Dtest=AssistantConversationHttpTest,AssistantConversationDisabledTest,AssistantConversationGatewayDownTest,HermesConversationServiceTest -Djava.io.tmpdir=/Users/lify/.hermes/cache/scratch`：46 tests / 0 failures / 0 errors / 0 skipped，退出码 0；这是 H2 + 协议替身契约回归，不是实际 Hermes 模型验收。
- 本轮完成标准补充：真实浏览器验证已挂载的 App 页面、桌面/窄屏布局与失败显示；独立复核亲自读代码与运行测试后，才判定 Slice 1 是否通过。不得把仅聊天切片标为整个计划完成。

### Slice 1 最终回执

- 首轮独立复核 FAIL：真实 ASSISTANT 消息 turnId 可空、参数拒绝恢复、消息区重叠、错误 messageId 解除门禁。已逐项加入行为 RED 回归并修复。
- 修复后父任务全量：211 文件 / 1674 tests passed，退出码 0；类型检查和生产构建退出码 0。构建仍有既存 :deep 和 chunk size 警告。
- 新一轮独立复核 `deleg_c4600b71`：PASS，仅限 Slice 1。复核者亲自运行 3 文件 / 51 专项测试、构建、diff 检查和真实 App 浏览器脚本，未发现新问题。
- 浏览器：`cd apps/web && node e2e/assistant-chat.browser.mjs`，1440px 与 390px 通过。验证消息/输入区几何不重叠、发送按钮未被覆盖、横向无溢出。HTTP 为显式测试替身，不是实际 Hermes E2E。
- 当前为显式刷新消息，无后台轮询或虚假流式效果；新增会话只在首条消息发送时创建。
- 尚未提交、推送或改动生产配置；数据库与 API 未变。
- 下一可验证切片：Slice 2a，全局右侧助手面板及路由切换保持会话。结构化卡片、会话列表、真实工具和模型闭环仍分别待实施验收。

### Slice 2a 实施回执（全局右侧助手面板）

- 新增 `useAssistantWorkspace`：整个登录会话只创建一个项目列表 + 对话实例；右侧面板与 `/assistant` 页面共用它，收起/展开、普通导航切换均不创建第二个会话。
- 顶栏 `AI 助手`、首页底部入口、侧栏「AI 助手」统一打开右侧面板，不改变当前业务路由；`/assistant` 深链仍渲染同一实例的展开页，此时不再叠加停靠副本。
- 宽屏使用 `AppShell` 既有 inspector 槽位停靠（约 320–400px，业务区保留主要宽度）；`compact/narrow`（<1180px）改用既有 `ResponsiveDrawer` 右侧抽屉覆盖，`900px` 以下同样为抽屉。
- 面板显式提示「收起面板只会隐藏界面，不会取消已提交的后端处理」；关闭仅卸载视图，对话状态与在途请求保留在 App 根作用域。无 localStorage 对话转录、无新增假工具/流式/状态。
- 登出、用户/项目切换仍触发项目列表与对话清理；既有守卫导航逻辑未改动。
- 行为 RED：新增 `App.assistantPanel.test.ts` 先失败 3/4（`assistant-panel` 不存在），实现后 5/5 通过。覆盖业务页保持、隐藏/展开同一会话、普通导航后保留、`/assistant` 单实例、侧栏/页脚入口、窄屏抽屉、登出清理。
- 聚焦回归：`AssistantChatView`、`useAssistantConversation`、仓库、`AppShell`、`App.*` 共 197 条通过；`vue-tsc --noEmit` 退出码 0；前端全量 212 文件 / 1679 tests 通过；生产构建退出码 0（既有 `:deep`、chunk size 警告保留）。
- 浏览器：`node e2e/assistant-chat.browser.mjs` 在 1440/390 下验证 `/assistant` 与停靠/抽屉两种形态、隐藏后复用会话、消息历史独立滚动且不遮挡输入区、宽度 1440 导航时面板保持、390 抽屉模态关闭后导航、无横向溢出，全部 PASS；HTTP 仍为显式测试替身，非真实 Hermes E2E。
- 限制：窄屏抽屉为模态覆盖，打开时需先收起再操作后方页面；未实现结构化卡片、会话列表、真实工具调用与模型闭环。

### Slice 2a 独立复核回执

- `deleg_1bd0cebf`：PASS，仅限全局助手停靠面板；复核者未修改生产代码或提交。
- 亲自执行助手专项 4 文件 / 56 tests、App 系列 22 文件 / 198 tests、生产构建及 diff 检查，均通过。这两组测试范围有交集，不相加为唯一测试总数。
- 现有浏览器 harness 4 场景通过；额外探针验证 1180/1179/900/899/390px、1440↔1179 动态切换、项目切换、登出重新登录和延迟项目响应隔离，均通过。
- 残余风险：抽屉打开动画的初始 0–200ms 内容暂处视口右侧；稳定态和交互通过，但未证明首帧不裁切。该项保留为后续浏览器验收项，不扩大为“全部帧通过”。
- 父任务复跑：前端全量 212 文件 / 1679 tests、4 浏览器场景、构建与 diff 检查均通过。
- 仍未进行真实 Hermes/模型/工具验收，尚不能称“对话控制平台所有功能”完成。结构化动作与业务确认、会话列表、Runner 证据及真实端到端 Gate 保持待办。

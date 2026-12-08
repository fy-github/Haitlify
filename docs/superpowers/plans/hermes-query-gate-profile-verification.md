# Query-gate 启动入口实测记录

结论：受支持三服务入口已在 UTM 启动并读回健康，Java guard 未修改。**仅启动前置通过，真实查询/登录 Gate 未通过**；独立复核待父任务执行。

## 实现范围

- `environment-preflight.mjs --profile query-gate`：复用全部原隔离检查，固定三服务/资源名/结果挂载、mysql 数据源、secret、Runner=false、Hermes/Java base digest。
- 独立 `start-query-gate.sh`：仅 check/verify/start/status/stop；start 必须复验已存在 PASS，检查资源归属与宿主端口，等待三服务健康并读取运行时护栏；不删除资源。
- `deploy/isolated/query-gate/`：compose、固定摘要 base 参数的 JAR runtime Dockerfile、专用 dockerignore、README。
- 原 full-stack compose 的未提交修改原样保留；Java guard 与默认 full profile 未放宽。

## 本地验证

- query-gate 首个测试 RED：未知 `--profile`，1 failure；严格资源/结果/凭据/digest 负例 RED：6 failures；新增 Java digest 负例 RED：1 failure。
- `node --test scripts/preflight/environment-preflight.test.mjs scripts/preflight/query-gate-preflight.test.mjs`：261 tests / 261 pass / 0 fail / 0 skipped，exit 0。
- Dockerfile 加 passwd 用户修复后再跑 query suite：19 tests / 19 pass / 0 fail / 0 skipped，exit 0。
- `mvn -f server/platform/pom.xml clean package -Dtest=IsolatedEnvironmentGuardTest`：38 tests / 0 failures / 0 errors / 0 skipped，BUILD SUCCESS，exit 0。不是全 Java suite。
- `environment-preflight.mjs scan --json`：PASS / 0 findings。
- 原 suite 首跑 241/242：已有 compose 的 query callback `http://platform:8080` 与一个非 loopback 正例触发聚合旧端口规则。用 profile 改动前脚本复现同样失败，随后只移除该专用测试 fixture 的 callback，未放宽生产聚合规则。

## UTM 实测

目标：`<vm-user>@<vm-host>:/home/lify/haitlify-gate`。

- 新资源前缀 `haitlify-isolated-query-gate`，未复用早期 `haitlify-query-gate-*` 容器/卷。
- `.env` 仅目标机 chmod 600，密钥无回显/未复制回仓库；无模型密钥注入、无模型调用。
- `check` PASS；hash：`72b3bcfe92d183bd7bee5cb487a7bdef52adad183976464abb2770c908414457`。
- `start` exit 0；mysql/platform/hermes 均 healthy。
- 全部 cap_drop ALL / no-new-privileges / 非 root；platform/hermes 只读根；只有 platform 发布 `127.0.0.1:38082`。
- `/actuator/health`：`{"groups":["liveness","readiness"],"status":"UP"}`。
- MySQL 直读：database=`haitlify_isolated`；Flyway 最新 version=`84`, success=`1`；schema tables=`106`。日志记录 validated/applied 83 migrations。
- Hermes TCP JSON-RPC 未知方法回包 id=1 / error.code=-32601（无模型）。探针最初未跳过启动通知导致 KeyError，修正客户端按 id 关联后成功，非服务故障。
- 实际容器 `APP_ENV_ID=haitlify-isolated`；注入 hash 等于只读挂载 PASS 文件 hash，profile=query-gate。
- 对运行镜像另起 `java -jar`、清空 hash：exit 1，实际 guard 拒绝 `缺少 APP_ENV_PREFLIGHT_HASH`，未连接/迁移数据库。
- 停止后分别修改 config 和 stored hash：`verify`、`start` 四次均 exit 1 / `config-hash FAIL`。恢复精确原字节后 verify exit 0。
- 最终按入口 stop 并回读：三容器均 Exited；卷/网络/镜像保留；`containerlab-app` 仍 running/healthy，StartedAt=`2026-12-04T06:09:42.218517154Z`。

## 已遇到/仍待处理

1. 首次 build 被原平台 `.dockerignore` 排除 target JAR，增加专用 Dockerfile ignore 文件后解决。
2. 首次平台启动已成功迁移并写入初始 admin，但随后生成密码文件失败：`/.haitlify` 只读。runtime Dockerfile 增加 uid=10001、home=/tmp 的 passwd 用户后，健康启动通过；**已保存 admin 记录但首个密码未落盘，因此现有测试库 admin 口令不可恢复，当前未做登录验证**。不能把重新健康启动算凭据恢复，也未擅自删除/改 admin 或数据库；业务 Gate 前需经正式安全恢复/重置路径处理。
3. Hermes 固定版本输出 SQLite 3.46.1 WAL 警告并退回 DELETE journal；未更新版本/修改 runtime。
4. 停止 Hermes exit 137（Docker stop 超时后结束），platform exit 143，MySQL exit 0；确认已停，但不宣称优雅退出验收。
5. 未运行 full Java suite、UI、真实查询/模型、多租户 Worker、全栈 A0-E；未 commit/push。独立复核尚未执行。

## 真实查询 Gate 结果（2026-12-08）

**通过**：真实 UI API → platform → Hermes → `query_interface_cases` → MySQL → 结构化结果回写。

- 会话 `USER` 与 `ASSISTANT` 均 `COMPLETED`；`tool_result_json` = `{"total":1,"items":[{"caseId":"query-gate-login-001",...,"module":"登录模块","caseType":"接口测试"}],"truncated":false,"keyword":"登录","limit":50}`。
- 助手回复为同一事实的 Markdown 表（1 条用例），不是模型自由文本冒充查询。

### 依次定位并修复的 6 个真实缺陷

1. **Docker healthcheck 抢占单客户端槽位**（bridge）：空连接被登记为 TCP client，平台连接被判 busy，且 busy 回包无 `id` 致 Java 静默超时。改为首帧前不占用槽位、busy 回 `-32001` 带原始 id。
2. **`gateway.ready` 启动竞态**：先登记 client 再启动 child，避免 readiness 帧丢失。
3. **Java 持久连接 `SO_TIMEOUT` 有限**：空闲即杀读线程（`Read timed out`）。改为 `SO_TIMEOUT=0`，单次 RPC 仍由 `future.get` 提供硬预算。
4. **部署 JAR 陈旧**：`mvn test` 只编译不打包，前面修复未进入运行镜像；改为 `package` 后重发。
5. **`ReadOnlyCaseQueryService.lastResult` NPE**：账本行存在但 `tool_result_json` 为 NULL 时 `findFirst()` 触发 `Optional.of(null)`，把「没有查询事实」变成结果未知。修前测试 RED（NPE），修后返回 null，调用方落 FAILED 并给出准确文案。
6. **Hermes 镜像缺 MCP SDK**：`discover_mcp_tools()` 因 `MCP SDK not available` 直接跳过，模型永远看不到工具。Dockerfile 安装 `mcp==2.0.0`（与 hermes-agent 的 `mcp` extra 对齐）并校验 `import mcp, httpx2`。

### 环境侧确认（非代码缺陷）

- Magpie 上游 `ikuai-20260309/gpt-6-*` 全部 HTTP 404；仅 `deepseek-v4-pro/flash` 返回 200。运行时模型改为 `deepseek-v4-pro`（Hermes profile 内，不入库）。
- 只读能力 TTL 硬上限 2 分钟（`ReadOnlyCaseCapabilityRegistry.MAX_TTL`）：把 TTL 调到 300s 会让平台启动失败，属预期安全边界；查询轮次预算改为 `APP_ASSISTANT_CONVERSATION_REPLY_TIMEOUT_SECONDS=240`。
- 本地构建镜像无法用 `repo@sha256:` 解析（docker 会去 registry 拉取），query-gate 允许显式 `:local` 构建标签，仍拒绝 `latest` 等浮动 tag。

### 回归

- `node --test scripts/preflight/environment-preflight.test.mjs scripts/preflight/query-gate-preflight.test.mjs`：264/264 PASS。
- `python3 -m unittest discover -s deploy/isolated/hermes`：9/9 PASS。
- Java 定向（conversation/gateway/readonly）253 tests PASS；`git diff --check` 通过。

## 独立复核（deleg_9fb87d7c）：PASS

复核方在自己的新会话（`requestId=verify-…`）上重跑真实链路：202 → 约 10s 终态 COMPLETED，API 与实际库行逐字节一致；Hermes 日志显示 `mcp__haitlify__query_interface_cases` 注册并被调用；伪造 capability → 401；轮末 `mcp_servers: {}`。六项修复逐条对照源码与运行字节码确认，安全边界未被放宽（guard 哈希仍由入口注入、capability TTL ≤2 分钟、按轮授权、无共享卷）。

### 复核指出的偏差与已处理

| 偏差 | 处理 |
|---|---|
| VM 源码树落后于工作树（构建产物 ≠ 上下文源码） | 已同步 `HermesTcpGateway.java`、`ReadOnlyCaseQueryService.java`、`AssistantConversationService.java`、`HttpGatewayMcpControl.java` 与全部 preflight 脚本到 VM |
| 入口在普通 SSH（无 node PATH）下直接失败 | `start-query-gate.sh` 追加 `~/.local/node/current/bin`、`/usr/local/bin`、`/opt/homebrew/bin` 探测；已用 `env -u PATH` 实测 `status` 通过 |
| `reply-timeout` 放行但无取值边界 | 预检新增 30..600 整数校验，并补两条负例（5000/5 均拒绝） |
| `:local` 可变标签不可审计 | `start` 现在回读并落盘 Hermes 镜像 ID（`.preflight/hermes-image-id.txt`），启动回执同时打印 |

复核后的复测：266/266 preflight PASS、bridge 9/9 PASS、Java 全量 1083 tests（0 failures/errors，11 skipped，BUILD SUCCESS）、`git diff --check` 通过；重启后再次真实查询 21s COMPLETED 且 `tool_result_json` 含真实用例。

### 仍需接受（未修）的残余风险

- capability URL 会出现在 Hermes `agent.log`：窗口 120s 且轮末撤销，能读 hermes 状态卷者可在窗口内复用。
- `mcp==2.0.0` 的传递依赖未逐个锁定。
- 平台只保证「有权威工具事实」，不校验模型散文与事实一致；界面应以 `toolResultJson` 为准。
- 本 Gate 仅覆盖单用户/单项目只读查询，不代表多租户 Worker、执行、报告或全栈 A0-E。

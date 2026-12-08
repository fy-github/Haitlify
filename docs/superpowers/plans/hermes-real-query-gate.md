# 真实只读查询 Gate：UTM 隔离实例实施计划

状态：已获用户“继续”授权；代码/协议切片 PASS，进入真实业务 Gate 准备。真实 Gate 失败不回退为 mock 成功。

## 目标

在 UTM Ubuntu 主机上启动唯一受支持的 `deploy/isolated` 测试栈，使用固定 Hermes v0.22.2、Magpie 代理和明确标记的测试项目/接口用例数据，从真实右侧助手查询并回读事实。

## 当前前置事实

- VM：`<vm-user>@<vm-host>`，Ubuntu 24.04.4 ARM64，Docker 可用；现有 `containerlab-app` 不得停止或复用。
- Hermes 源码：`/home/lify/hermes-agent`，v0.22.2 / `d923a5eb487a17c0a68801bba9ef0f56c81040a8`，依赖探针和无模型 stdio 协议探针通过。
- Magpie：VM 可达 `<model-base-url>`；真实流式模型探测已返回 `MAGPIE_GATE_OK`。密钥只由父任务从本机授权配置安全传递，不落库、不写代码、不在日志回显。
- 当前 VM 没有 Haitlify checkout、数据库、Runner 或 Hermes 容器；本机和 VM 约定端口均无 Haitlify 服务监听。
- `deploy/isolated/compose.yaml` 需要独立 MySQL、platform、web-runner、web、Hermes 基础镜像，并要求 `.env` 与预检 hash；不能直接 `docker compose up`。

## 执行阶段

### 实施调整：查询 Gate 不构建无关服务

首次全栈启动尝试证明 Docker Hub 拉取瓶颈，但查询任务不需要 Web Runner、nginx 或 Node 镜像。改为临时、可回收的 query-only 栈：MySQL + platform + Hermes；Web UI 继续由 Mac 上的 Vite 提供，通过 SSH 隧道访问 VM 的 platform。该临时栈不替代 `deploy/isolated` 的完整发布验收，也不改变多租户/Runner 生产 Gate。

- 保留已导入的 MySQL ARM64 与固定 Hermes 镜像；platform 使用已存在 JDK 基础镜像构建临时 ARM64 runtime 镜像，避免再次拉取 JRE。
- Hermes 与 platform 共享只读/可控的测试配置路径，仅在 query Gate 显式启用 query capability 配置与回读；不读取个人 profile。
- 不启动 web-runner、web、Chromium；目标是证明真实 UI→platform→Hermes→query MCP→MySQL→UI 查询链，执行/截图/报告仍不在本 Gate。
- 临时 compose、配置和密钥只放 VM 私有 scratch，Gate 结束用 `stop`，不删除卷/资源，读回其状态；不动现有 `containerlab-app`。

### G0：复制与固定来源

1. 将当前冻结仓库工作树以不含 `.env`、凭据、`.git`、构建产物的归档传到 VM 独立目录，例如 `/home/lify/haitlify-gate`；保留 SHA256 manifest。
2. 检查 VM 磁盘、Docker images、网络和现有容器；不清理/停止现有资源。
3. 用固定 Hermes 源码构建不可漂移的本地基础镜像；记录 Dockerfile、源码 commit、镜像 ID/digest。若空间或架构构建失败，停止并报告，不用 `stable/latest` 替代。
4. 仅为隔离栈在 VM 生成随机 `.env`（不回传值），设置 Magpie `base_url/model/provider` 的安全注入方式；Hermes profile 不挂载个人目录。

### G1：预检与启动

1. `scripts/preflight/start-isolated-stack.sh check`，读取只读预检结果和 resolved hash。
2. `verify` 后才允许 `start`；记录 compose 配置和容器身份，不手工伪造预检 JSON/hash。
3. 启动后执行 `status`、`runtime`、health readback；任何容器护栏失败即停止业务验证，按脚本授权范围保留资源，不执行 down -v/prune。
4. 记录平台、web、runner、Hermes 端口只绑定回环；从宿主访问 web 入口，容器内 platform→Hermes/runner 访问单独检查。

### G2：创建明确测试数据

1. 通过真实登录/业务 API 建立独立测试用户、租户、项目和带标记的接口用例；不直接 SQL seed、不使用已有用户真实数据、不把查询结果写成预期答案。
2. 记录项目/用例标记和正式 API 响应句柄；权限主体只由登录会话派生。
3. 若认证入口或数据创建 API 不可用，停止 Gate，报告缺口；不把数据库直读或 fixture 当业务成功。

### G3：真实助手查询

1. 从 web 右侧助手选择项目并点击“查询接口用例”。
2. 发送自然语言查询；只允许 `query_interface_cases(keyword, limit)`，scope 从服务端对话上下文派生。
3. 收集可核对证据：浏览器请求/响应、Hermes gateway 工具事件、MCP capability 绑定/撤销、平台数据库事实、UI 结构化卡片。
4. 验证：命中标记用例、空结果、超过 limit 截断、越项目拒绝、角色撤权/失效 capability 拒绝；查询不产生写入/执行副作用。
5. 如果 Hermes 仅回复文本但未发生工具调用或 DB 读回，不算成功。

### G4：清理与独立复核

1. 会话终态后回读 capability 已撤销、query 临时缓存已清理、永久 tool result 归属正确；收集容器/卷/临时目录状态。
2. 停止隔离栈只使用 `start-isolated-stack.sh stop`；不删卷/网络/镜像，除非用户再次明确授权清理。
3. 独立复核以 UI→Hermes→MCP→DB→UI 证据链判定 Gate；测试替身、协议探针、截图不能替代真实 Gate。

## 阻断条件

- Hermes 基础镜像无法在 ARM64 构建或 Magpie 在容器网络不可达：暂停，不切 stable/latest、不把文本响应算成功。
- deploy/isolated 当前声明 Hermes 执行单元拓扑仍未完成；本 Gate 只验证单用户/单项目只读查询，不关闭多租户 Worker/生产隔离 Gate。
- 任何真实平台启动需要用户密码/2FA/第三方凭据时，不从聊天接收或代填；使用已有安全登录态或请用户在界面完成。

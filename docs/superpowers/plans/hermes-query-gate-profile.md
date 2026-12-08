# Query-only 隔离 Gate 启动入口计划

状态：用户已授权继续；仅解决真实只读查询 Gate 的启动前置，不扩大为完整 A0-E 或生产 Worker Gate。

## 目标

为 `mysql + platform + hermes` 三服务的 query-only 测试栈提供一个受支持、可验证的启动入口，让 platform 的 `IsolatedEnvironmentStartupGuard` 继续 fail-closed，而不是手工注入 hash 或复用完整栈的预检结果。

## 设计

- 新增独立的 query-gate compose/预检路径，project/container/network/volume 全部使用 `haitlify-isolated-query-gate-*` 前缀；数据库仍为独立 MySQL/卷中的 `haitlify_isolated`，不复用完整栈数据库资源。
- 预检结果单独写入 VM 私有 `deploy/isolated/query-gate/.preflight/query-gate-preflight.json`，resolved hash 与启动注入值一致。
- profile 在预检入口明确选择 `--profile query-gate`；`APP_ENV_ID` 保持 `haitlify-isolated`，Java guard 无修改，数据源严格指向独立网络的 `mysql:3306/haitlify_isolated`，不放宽旧资源/端口/个人挂载规则。
- query-only compose 不启动 web、web-runner、Chromium；Web UI 由 Mac Vite 运行并通过 SSH tunnel 访问 platform。该 profile 只用于本次只读查询 Gate，不宣称完整部署通过。
- 启动入口只允许 `check|verify|start|status|stop`；不提供 down/prune/rm。现有 `deploy/isolated` 启动入口和 A0-E 预检行为保持不变。
- Hermes 使用固定本地 ARM64 镜像 digest，platform 使用已导入 JDK 构建的临时镜像；所有 secret 仍在 VM 私有 `.env`，不进入 repo。

## 验收

1. query-gate 预检实际 PASS，拒绝旧资源、未声明服务、错误 datasource、缺 secret、非回环端口。
2. platform 使用 query-gate env/hash/result 文件成功启动，Flyway 完成，Hermes/MySQL healthy。
3. 改 hash/config 后 verify/start 失败；不直接 docker compose up 作为成功路径。
4. 真实查询前先通过 health/readback，再建立测试数据和登录验证。
5. 完成后 stop，保留卷/镜像供复核；不把启动成功当业务 Gate 成功。

## 不做

不改数据库迁移、不绕过 guard、不启动真实 Runner、不修复冷恢复、不修改 Magpie 配置、不删除现有 containerlab 资源、不提交推送。

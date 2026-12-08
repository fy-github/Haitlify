# Query-only 隔离启动入口

本 profile 只运行 `mysql / platform / hermes`，不运行 web、Runner 或 Chromium，不代表完整部署/真实模型业务 Gate 通过。

- project 与所有资源精确前缀：`haitlify-isolated-query-gate`。不复用早期 VM 临时 `haitlify-query-gate-*` 资源。
- `APP_ENV_ID=haitlify-isolated`，数据库仍为 `mysql:3306/haitlify_isolated`，但位于独立数据库卷/网络；**Java startup guard 无修改、无跳过分支**。
- 复用完整预检的隔离、数据源、端口、挂载、构建、权限、secret 检查；`--profile query-gate` 只改变服务集合与精确资源/结果路径，并额外强制 Runner=false。这里的 profile 不是 Compose `profiles:`。
- 只发布 `127.0.0.1:38082`；MySQL、Hermes 无宿主端口。
- 结果文件：本目录 `.preflight/query-gate-preflight.json` → 容器 `/app/preflight/query-gate-preflight.json`（只读）。这是配置一致性检查，不是对有 Docker/文件写权限操作者的真实性认证。

## 目标机准备

需要 Node ≥20、Docker Compose（支持 `config --no-env-resolution`、`up --wait`）、Linux `ss`。

1. 本机运行测试并打包 `mvn -f server/platform/pom.xml clean package`，将源文件与 `server/platform/target/platform-0.1.0-SNAPSHOT.jar` 同步至目标机。不得同步 `.env` 或个人 Hermes home。
2. 目标机本目录创建 chmod 600 的 `.env`，仅填入以下键（无默认 secret）：
   - `HAITLIFY_ISOLATED_MYSQL_ROOT_PASSWORD`
   - `HAITLIFY_ISOLATED_DB_PASSWORD`
   - `HAITLIFY_ISOLATED_SECRET_KEY`（32 字节 Base64）
   - `HAITLIFY_QUERY_JAVA_IMAGE=eclipse-temurin@sha256:<实际本地 ARM64 digest>`
   - `HAITLIFY_ISOLATED_HERMES_IMAGE=<固定 Hermes 基础镜像>@sha256:<实际 digest>`
   - 可选 `HAITLIFY_ISOLATED_HERMES_GATEWAY_CMD`（默认 `python3 -m tui_gateway.entry`）
3. Hermes 基础镜像需包含解释器/固定源码并已创建 uid 10001 可写的 `/state`；首次命名卷从镜像目录初始化。不由启动脚本启动额外 root helper 修权。不得挂载个人配置；本次启动验收不注入模型密钥。

## 唯一启动路径

```sh
scripts/preflight/start-query-gate.sh check
scripts/preflight/start-query-gate.sh verify
scripts/preflight/start-query-gate.sh start
scripts/preflight/start-query-gate.sh status
scripts/preflight/start-query-gate.sh stop
```

`start` 要求已有 PASS，先复验旧 hash，配置变更时拒绝而非自动重签；有意修改后必须显式重新 `check`。之后执行目标机端口/资源检查、构建、等待健康、读取运行时护栏。结果/检查日志保存在 `.preflight`；验证不覆盖原 PASS 文件。未知动作/多余参数、down/prune/rm 均拒绝。`stop` 仅停止固定三容器并回读状态，不删除卷/网络/镜像。启动失败可能留下部分容器，应使用此入口 stop 后排查。

hash 绑定的是脱敏 Compose 结构，不认证 JAR、镜像内容或 secret 值。发布时另外保留 JAR/脚本文件 SHA256 与实际镜像 ID；只有拥有目标机部署写权限的操作者可运行入口。

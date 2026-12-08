# Linux Hermes 运行时预检回执

范围：已获用户授权使用 UTM Linux。仅运行环境准备与无模型协议验证；不是 R2-B 或业务闭环 PASS。

## 已执行

- SSH 公钥登录成功。Ubuntu 24.04.4 LTS aarch64，Docker 29.6.1 可访问。保留已有 containerlab 服务；未改 VM 网卡、路由或防火墙。
- 固定官方源码 v0.22.2 / d923a5eb487a17c0a68801bba9ef0f56c81040a8，最后 `git status --porcelain` 为空。
- 官方安装器尝试失败于远程全历史克隆与本地浅仓库克隆。停止已识别的安装进程并删除本次失败的克隆目录；未将安装器宣称成功。
- 后改用源码依赖环境：uv 0.13.12，Python 3.14.10，`uv sync --locked --no-install-project --no-dev` 退出 0，安装 66 包。该环境是探针/开发依赖环境，不是已完成的 PM 受管发布运行时或可部署镜像。
- 不读取或复制个人模型配置/密钥，不新增 API provider 凭据。CLI help 与直接导入可用，不等于模型调用可用。

## 工具边界探针

使用已有 `scripts/preflight/worker-pool-probe.py`，固定提交的 git archive、临时空 HOME、禁 socket connect。真实 AIAgent 初始化、请求组装及外层工具门禁通过，退出 0：

- mcp__haitlify__generation_context
- mcp__haitlify__draft_create
- mcp__haitlify__draft_get

network_attempts=0。工具 schema 来自探针注册的确定性夹具，未调用真实平台 MCP、模型、Runner。

## stdio 协议探针

使用 hermes-agent skill 的 `probe-host-protocol.py tui`；清空环境变量，显式空临时 HOME/HERMES_HOME/TMPDIR，固定源码 PYTHONPATH 和依赖解释器。9 项检查通过，退出 0：

- 创建会话返回 runtime/stored id，两会话 runtime id 不同。
- 未知方法 -32601，未知恢复 4007，未知中断 4001，伪造 approval 4001。
- 实际空会话中断返回 interrupted。
- stored id 恢复返回 session_id/stored_session_id/message_count/messages/info。
- 伪造响应和未知通知后进程仍存活。

注意：探针对合法 resume 只验证非空状态，不足以证明严格身份相等、跨进程恢复或 Java 适配器兼容性。未验证真实审批/澄清交互、流式消息、实际工具调用或模型。回复中默认 model 名称不是模型运行证据。

## 清理读回

运行结束检查：相关安装器和探针进程为空，临时 protocol 目录为零；源码提交未漂移，原 containerlab 服务仍运行。宿主约余 9.2 GiB 磁盘；不进行大型完整 Docker 构建或清理用户已有镜像。

## 下一执行门

1. 审计固定版本实际 resume/history/capabilities 字段，并对 Java stdio 适配器做行为 TDD；不靠 TCP 姐妹实现推断能力。
2. 补 Worker Host Adapter 的真实 configure/readback/grant/cleanup 与 generation 来源链接线，保持权限和网络隔离。
3. 在隔离环境验证真实 MySQL、MCP、模型和 Runner；凭据通过安全渠道配置，不能复制操作者 profile。

尚未完成：受管安装、正式镜像、真实工作负载隔离、业务工具/执行/报告闭环。预检通过不能关闭这些 Gate。

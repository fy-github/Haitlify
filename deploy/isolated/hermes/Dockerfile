# Hermes 执行单元镜像（在官方 Hermes 镜像上加一层 TCP↔stdio 桥）。
#
# 基础镜像不放进仓库：由操作者显式提供（HAITLIFY_ISOLATED_HERMES_IMAGE），
# 构建/拉取方式见 deploy/isolated/README.md「Hermes 执行单元」。
# 这样仓库里不含 Hermes 源码，也不会在构建时静默拉一个会漂移的 tag。
ARG HERMES_BASE_IMAGE
FROM ${HERMES_BASE_IMAGE}

USER 0
COPY --chmod=0755 bridge.py /opt/hermes-bridge.py

# MCP SDK：Hermes 的 MCP 工具发现依赖 `mcp` 包，官方镜像默认不带 optional extra，
# 缺它时 discover_mcp_tools() 直接跳过（日志：MCP SDK not available），平台写入的
# 只读查询端点就永远不会变成模型可调用的工具。版本与 hermes-agent 的 `mcp` extra 对齐。
RUN /opt/hermes/.venv/bin/python -m ensurepip --upgrade \
 && /opt/hermes/.venv/bin/python -m pip install --no-cache-dir "mcp==2.0.0" \
 && /opt/hermes/.venv/bin/python -c "import mcp, httpx2"

# 只留最小运行时目录：状态目录单独用命名卷挂载，其余根文件系统只读。
ENV HERMES_HOME=/state \
    HERMES_BRIDGE_HOST=0.0.0.0 \
    HERMES_BRIDGE_PORT=9420 \
    HERMES_CONTROL_HOST=0.0.0.0 \
    HERMES_CONTROL_PORT=9421 \
    PYTHONUNBUFFERED=1

USER 10001:10001
EXPOSE 9420 9421
ENTRYPOINT ["python3", "/opt/hermes-bridge.py"]

#!/usr/bin/env bash
# 把仓库里的助手人格模板与工作目录写进 Hermes 执行单元的状态卷。
#
# 背景：Hermes 执行单元的状态卷（haitlify-isolated-hermes-state）里必须有两样东西，
# 否则「模型能回话」不等于「回的是这个平台的助手」：
#   1) /state/config.yaml —— 模型 provider 配置（含 API Key，**绝不入库**，由操作者自己提供）；
#   2) /state/SOUL.md     —— 助手人格。缺它时 Hermes 用内置身份，会自称通用编码助手。
# 本脚本只负责 (2) 以及必需的目录，并把 (1) 的存在性当场读回；不写入、不覆盖任何密钥。
#
# 用法：
#   scripts/preflight/seed-hermes-state.sh            # 写入人格 + 校验模型配置，必要时重启 hermes
#   scripts/preflight/seed-hermes-state.sh --check    # 只读校验，不写文件、不重启
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/deploy/isolated/compose.yaml"
ENV_FILE="${HAITLIFY_ISOLATED_ENV_FILE:-$ROOT_DIR/deploy/isolated/.env}"
CONTAINER="haitlify-isolated-hermes"
PERSONA="$ROOT_DIR/deploy/isolated/hermes/assistant-persona.md"
WORKSPACE="/state/workspace"

die() { echo "拒绝执行: $*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "缺少 docker"
[ -f "$PERSONA" ] || die "缺少人格模板 $PERSONA"
docker inspect "$CONTAINER" >/dev/null 2>&1 || die "容器 $CONTAINER 不存在；先启动隔离栈"

read_size() { docker exec -u 10001 "$CONTAINER" sh -c "stat -c %s '$1' 2>/dev/null || echo 0"; }

check_state() {
  local persona_size config_size
  persona_size="$(read_size /state/SOUL.md)"
  config_size="$(read_size /state/config.yaml)"
  echo "SOUL.md   ${persona_size} 字节"
  echo "config.yaml ${config_size} 字节"
  [ "$persona_size" -gt 0 ] || echo "WARN: /state/SOUL.md 缺失或为空 —— 助手会退回 Hermes 内置身份" >&2
  [ "$config_size" -gt 0 ] || echo "WARN: /state/config.yaml 缺失或为空 —— 模型 provider 未配置，对话必然失败" >&2
  [ "$persona_size" -gt 0 ] && [ "$config_size" -gt 0 ]
}

if [ "${1:-}" = "--check" ]; then
  check_state
  exit $?
fi

# 1) 人格：直接从仓库模板写入状态卷（0600，owner 10001）。
docker exec -i -u 10001 "$CONTAINER" sh -c \
  "mkdir -p $WORKSPACE && cat > /state/SOUL.md && chmod 600 /state/SOUL.md" < "$PERSONA"
docker exec -i -u 10001 "$CONTAINER" sh -c \
  "cat > $WORKSPACE/SOUL.md && chmod 600 $WORKSPACE/SOUL.md" < "$PERSONA"

# 2) 模型配置只校验，不生成：它含密钥，必须由操作者自己放进状态卷。
if ! check_state; then
  cat >&2 <<'EOF'

模型配置缺失。按以下方式提供（凭据不落仓库、不进日志）：
  # 从你自己已经可用的 Hermes 配置里只抽取 model / custom_providers 两段
  python3 - <<'PY'
  import yaml, pathlib, json, subprocess
  src = yaml.safe_load(pathlib.Path.home().joinpath('.hermes/config.yaml').read_text())
  mini = {'model': src['model'], 'custom_providers': src.get('custom_providers', []),
          'mcp_servers': {}}
  payload = yaml.safe_dump(mini, sort_keys=False, allow_unicode=True).encode()
  subprocess.run(['docker','exec','-i','-u','10001:10001','haitlify-isolated-hermes','sh','-c',
                  'cat > /state/config.yaml && chmod 600 /state/config.yaml'], input=payload, check=True)
  PY
EOF
  exit 1
fi

# 3) 人格在网关子进程启动时读取，改完必须重启执行单元。
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" restart hermes >/dev/null
for _ in $(seq 1 30); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || true)"
  [ "$status" = healthy ] && break
  sleep 2
done
echo "hermes=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$CONTAINER")"
echo "提示：provider 轮换或 SOUL 变更后，平台的 TCP 连接是旧的，需要 docker compose restart platform。"

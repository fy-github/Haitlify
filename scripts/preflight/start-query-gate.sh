#!/usr/bin/env bash
# Supported query-only entry. Never imports secrets into the shell or skips guard.
set -euo pipefail
if [ "$#" -ne 1 ]; then echo '只允许 check|verify|start|status|stop（一个参数）' >&2; exit 2; fi
case "$1" in check|verify|start|status|stop) ;; *) echo '只允许 check|verify|start|status|stop' >&2; exit 2;; esac
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DIR="$ROOT/deploy/isolated/query-gate"
STATE="$DIR/.preflight"
RESULT="$STATE/query-gate-preflight.json"
ENV_FILE="$DIR/.env"
PROJECT=haitlify-isolated-query-gate
PREFLIGHT="$ROOT/scripts/preflight/environment-preflight.mjs"
die() { echo "拒绝执行: $*" >&2; exit 1; }
# node 常常只装在用户目录（如 ~/.local/node/current/bin），普通 SSH 登录的 PATH 里没有。
# 只在「仍然是 node」的位置后置追加，绝不静默换成别家的解释器或跳过检查。
for candidate in "$HOME/.local/node/current/bin" /usr/local/bin /opt/homebrew/bin; do
  [ -x "$candidate/node" ] && PATH="$PATH:$candidate"
done
command -v node >/dev/null || die '缺少 node'
command -v docker >/dev/null || die '缺少 docker'
# The interpolation slot must be empty for checks. Only start sets it for up.
unset HAITLIFY_QUERY_PREFLIGHT_HASH
[ -f "$ENV_FILE" ] || die "缺少 ${ENV_FILE}（密钥只保存在目标机，不入库）"
mkdir -p "$STATE"
# Refuse concurrent check/start/stop so a second writer cannot replace the result.
mkdir "$STATE/entry.lock" 2>/dev/null || die '另一个 query-gate 入口正在执行'
trap 'rmdir "$STATE/entry.lock"' EXIT
compose() { docker compose --project-name "$PROJECT" --env-file "$ENV_FILE" -f "$DIR/compose.yaml" "$@"; }
check() { node "$PREFLIGHT" check --profile query-gate --compose "$DIR/compose.yaml" --env-file "$ENV_FILE" --require-secrets "$@"; }
stored_hash() {
  node -e '
    const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));
    if(p.verdict!=="PASS" || p.profile!=="query-gate" || p.project!=="haitlify-isolated-query-gate" || !/^[a-f0-9]{64}$/.test(p.resolvedConfigHash)) throw Error("必须先运行 check 生成 query-gate PASS 结果");
    process.stdout.write(p.resolvedConfigHash);
  ' "$RESULT"
}
verify() { local hash; hash="$(stored_hash)"; check --expect-hash "$hash" --no-host-checks --out "$STATE/verify.json"; }
# Fixed names are not enough: reject existing resources owned by another project.
owned_resources() {
  node --input-type=module - "$PROJECT" <<'JS'
import {execFileSync} from 'node:child_process';
const project=process.argv[2];
for(const [kind,names] of [['container',['mysql','platform','hermes'].map(s=>`${project}-${s}`)],['volume',['mysql-data','hermes-state'].map(s=>`${project}-${s}`)],['network',[`${project}-net`]]]) {
  for(const name of names) {
    let rows;
    try { rows=JSON.parse(execFileSync('docker',[kind,'inspect',name],{stdio:['ignore','pipe','pipe'],encoding:'utf8'})); }
    catch(e) { if(/no such|not found/i.test(String(e.stderr))) continue; throw Error(`无法验证 ${kind} ${name}`); }
    const labels=rows[0].Config?.Labels ?? rows[0].Labels ?? {};
    if(labels['com.docker.compose.project']!==project) throw Error(`拒绝复用非本项目 ${kind} ${name}`);
    if(kind==='container' && labels['com.docker.compose.service']!==name.slice(project.length+1)) throw Error('服务身份不匹配');
  }
}
JS
}
runtime() {
  node --input-type=module - "$PROJECT" <<'JS'
import {execFileSync} from 'node:child_process';
const project=process.argv[2];
const rows=JSON.parse(execFileSync('docker',['inspect',...['mysql','platform','hermes'].map(s=>`${project}-${s}`)],{encoding:'utf8'}));
for(const c of rows) {
  const service=c.Config.Labels['com.docker.compose.service'], h=c.HostConfig;
  if(c.Config.Labels['com.docker.compose.project']!==project || c.State.Health?.Status!=='healthy' || !c.State.Running || !h.CapDrop?.includes('ALL') || !h.SecurityOpt?.some(s=>/^no-new-privileges(?::true)?$/.test(s)) || !c.Config.User || /^(0|root)(:|$)/.test(c.Config.User) || (service!=='mysql'&&!h.ReadonlyRootfs)) throw Error(`运行时护栏/健康失败: ${service}`);
  if(Object.keys(c.NetworkSettings.Networks).join()!==`${project}-net`) throw Error('运行网络不匹配');
  for(const bindings of Object.values(c.NetworkSettings.Ports??{})) for(const b of bindings??[]) if(b.HostIp!=='127.0.0.1') throw Error('端口不是回环');
  console.log(`${service}: healthy; cap_drop=ALL; no-new-privileges; user=${c.Config.User}; read_only=${h.ReadonlyRootfs}`);
}
JS
}
case "$1" in
  check) check --out "$RESULT" ;;
  verify) verify ;;
  start)
    owned_resources
    [ -z "$(compose ps -q --status running)" ] || die '已有服务运行；先 stop，不覆盖运行中预检文件'
    # A changed stored result/config must FAIL; never silently bless drift at start.
    verify
    hash="$(stored_hash)"
    check --expect-hash "$hash" --out "$STATE/start-check.json"
    node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1])); for(const id of ["host-port-availability","resource-inventory"]) if(p.checks.find(c=>c.id===id)?.status!=="PASS") throw Error("目标机检查未通过: "+id)' "$STATE/start-check.json"
    HAITLIFY_QUERY_PREFLIGHT_HASH="$hash" compose up -d --build --pull never --wait --wait-timeout 300
    owned_resources
    runtime
    # `:local` 标签可变，镜像 ID 才是可审计事实：把它写进启动回执与结果目录。
    image_id="$(docker inspect -f '{{.Image}}' "${PROJECT}-hermes")"
    printf '%s\n' "$image_id" > "$STATE/hermes-image-id.txt"
    echo "hermes image: $image_id"
    node "$PREFLIGHT" inventory --out "$STATE/inventory-after-start.json" >/dev/null
    ;;
  status) owned_resources; compose ps -a; verify ;;
  stop)
    owned_resources
    # Never use an edited compose service list to choose what to stop.
    docker stop "$PROJECT-platform" "$PROJECT-hermes" "$PROJECT-mysql"
    node -e 'const {execFileSync}=require("child_process"); const p=process.argv[1]; const rows=JSON.parse(execFileSync("docker",["inspect",...["mysql","platform","hermes"].map(s=>p+"-"+s)])); if(rows.some(c=>c.State.Running)) throw Error("仍有 query-gate 服务运行"); console.log("query-gate 已停止；卷/网络/镜像保留")' "$PROJECT"
    ;;
esac

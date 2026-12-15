#!/usr/bin/env bash
#
# WenFlow 本地开发一键启动（Linux / macOS）。
#
# 用法：
#   ./start-dev.sh                # 生成 Prisma Client、部署迁移、同步 core prompts，然后起前后端
#   ./start-dev.sh --skip-prisma  # 跳过 Prisma / prompts 同步（数据库已就绪时更快）
#   ./start-dev.sh --no-browser   # 不自动打开浏览器
#   ./start-dev.sh --help
#
# 说明：
#   - Windows 请用 start-dev.ps1；不想在本机装依赖的请优先 docker-start.sh。
#   - 本脚本覆盖「本机开发」路径；Nginx / 局域网部署请走 Docker 或 PowerShell 脚本。
#
set -euo pipefail

NO_BROWSER=0
SKIP_PRISMA=0
for arg in "$@"; do
  case "$arg" in
    --no-browser) NO_BROWSER=1 ;;
    --skip-prisma) SKIP_PRISMA=1 ;;
    -h|--help)
      awk 'NR>1 && /^#/ { sub(/^# ?/, ""); print; next } NR>1 { exit }' "$0"
      exit 0 ;;
    *) echo "未知参数: $arg（可用: --no-browser --skip-prisma --help）" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend"
CONTRACTS_DIR="$SCRIPT_DIR/packages/contracts"
BACKEND_ENV="$BACKEND_DIR/.env"
BACKEND_READY_URL="http://127.0.0.1:3001/readyz"
FRONTEND_READY_URL="http://127.0.0.1:5173"

c_reset="\033[0m"; c_cyan="\033[0;36m"; c_green="\033[0;32m"; c_yellow="\033[1;33m"; c_red="\033[0;31m"
info(){ printf "${c_cyan}%s${c_reset}\n" "$*"; }
ok(){ printf "${c_green}%s${c_reset}\n" "$*"; }
warn(){ printf "${c_yellow}%s${c_reset}\n" "$*"; }
die(){ printf "${c_red}%s${c_reset}\n" "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "未检测到 node，请安装 Node.js（要求见 package.json engines，当前为 >= 22.23.4）"
command -v npm  >/dev/null 2>&1 || die "未检测到 npm"
# 版本要求从根 package.json 的 engines.node 读取，避免文档/脚本/CI 三处各说各话
REQUIRED_NODE="$(node -p "require('./package.json').engines.node.replace(/^>=\s*/, '')")"
NODE_OK="$(node -p "const r=process.argv[1].split('.').map(Number);const c=process.versions.node.split('.').map(Number);(c[0]>r[0]||(c[0]===r[0]&&(c[1]>r[1]||(c[1]===r[1]&&c[2]>=r[2]))))?'ok':'no'" "$REQUIRED_NODE")"
[ "$NODE_OK" = "ok" ] || die "Node.js 版本过低（$(node -v)），要求 >= ${REQUIRED_NODE}"

info "检查并自动补齐 backend/.env（密钥与本地默认项） ..."
node "$SCRIPT_DIR/scripts/setup-env.mjs" --auto || die "自动初始化 backend/.env 失败，可手动运行: npm run env:setup"

ensure_deps(){
  local dir="$1" name="$2" probe="$3"
  if [ -d "$dir/node_modules" ] && ( cd "$dir" && node -e 'require.resolve(process.argv[1])' "$probe" >/dev/null 2>&1 ); then
    return 0
  fi
  info "$name 依赖缺失或不完整，执行 npm ci ..."
  ( cd "$dir" && npm ci ) || die "$name 依赖安装失败；请修复上方 npm ci 报错后重试"
}
ensure_deps "$CONTRACTS_DIR" "contracts" "zod"
ensure_deps "$BACKEND_DIR" "backend" "ts-node/register"
ensure_deps "$FRONTEND_DIR" "frontend" "vite"

if [ "$SKIP_PRISMA" -eq 0 ]; then
  info "生成 Prisma Client 并部署迁移 ..."
  ( cd "$BACKEND_DIR" && npm run prisma:prepare )
  info "同步 core prompts ..."
  ( cd "$BACKEND_DIR" && npm run prompts:sync-core ) || die "prompts:sync-core 失败；修复后再启动，避免旧提示词静默生效"
fi

port_in_use(){
  local port="$1"
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    exec 3>&- 3<&-
    return 0
  fi
  return 1
}
for p in 3001 5173; do
  port_in_use "$p" && die "端口 $p 已被占用，请先停掉占用进程"
done

wait_ready(){
  local url="$1" tries="${2:-60}"
  for _ in $(seq 1 "$tries"); do
    if command -v curl >/dev/null 2>&1; then
      curl -fsS "$url" >/dev/null 2>&1 && return 0
    else
      node -e 'fetch(process.argv[1]).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' "$url" 2>/dev/null && return 0
    fi
    sleep 2
  done
  return 1
}

PIDS=()
kill_tree(){
  local parent="$1" child
  if command -v pgrep >/dev/null 2>&1; then
    for child in $(pgrep -P "$parent" 2>/dev/null || true); do
      kill_tree "$child"
    done
  fi
  kill "$parent" 2>/dev/null || true
}
cleanup(){
  warn "正在停止 WenFlow 开发进程 ..."
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do
    kill_tree "$pid"
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

info "启动后端 (http://localhost:3001) ..."
( cd "$BACKEND_DIR" && npm run dev:server -- --foreground ) &
PIDS+=("$!")

if wait_ready "$BACKEND_READY_URL"; then
  ok "后端就绪：http://127.0.0.1:3001/health"
else
  die "后端在 120s 内未就绪，请查看上方日志"
fi

info "启动前端 (http://localhost:5173) ..."
( cd "$FRONTEND_DIR" && npm run dev ) &
PIDS+=("$!")

if wait_ready "$FRONTEND_READY_URL"; then
  ok "前端就绪：http://127.0.0.1:5173"
else
  die "前端在 120s 内未就绪，请查看上方日志"
fi

AI_CONFIGURED="$(node -e "fetch('http://127.0.0.1:3001/readyz').then(r=>r.json()).then(d=>process.stdout.write(d?.checks?.aiConfiguration==='ok'?'1':'0')).catch(()=>process.stdout.write('0'))")"
LAUNCH_URL="http://localhost:5173"
if [ "$AI_CONFIGURED" != "1" ]; then
  LAUNCH_URL="http://localhost:5173/admin/overview"
fi

echo
ok "WenFlow 已启动（Ctrl+C 停止）"
echo "  前端:     http://localhost:5173"
echo "  管理后台: http://localhost:5173/admin"
echo "  后端 API: http://localhost:3001/api"
echo "  健康检查: http://localhost:3001/health"

if [ "$AI_CONFIGURED" != "1" ]; then
  echo
  warn "尚未配置 AI 模型密钥（已无 Key 启动，可在管理后台完成配置）："
  echo "  1. 打开管理后台: $LAUNCH_URL"
  ADMIN_NAME="$(awk -F= '/^INIT_ADMIN_NAME=/{print $2; exit}' "$BACKEND_ENV" | tr -d '\r' | sed 's/^["'\'']//;s/["'\'']$//')"
  ADMIN_PWD="$(awk -F= '/^INIT_ADMIN_PASSWORD=/{print $2; exit}' "$BACKEND_ENV" | tr -d '\r')"
  [ -z "$ADMIN_NAME" ] && ADMIN_NAME="admin"
  if [ -z "$ADMIN_PWD" ]; then
    echo "  2. 开发默认管理员: $ADMIN_NAME / ChangeMe_2026_Admin"
  else
    echo "  2. 管理员账号: $ADMIN_NAME（使用 backend/.env 中的 INIT_ADMIN_PASSWORD）"
  fi
  echo "  3. 按首页配置引导填写模型地址、API Key 并选择默认模型"
fi

if [ "$NO_BROWSER" -eq 0 ]; then
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$LAUNCH_URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$LAUNCH_URL" >/dev/null 2>&1 || true
  fi
fi

wait

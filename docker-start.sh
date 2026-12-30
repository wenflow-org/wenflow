#!/usr/bin/env bash
set -e

# 错误时暂停窗口，防止一闪而过
trap 'echo ""; echo -e "${RED}启动失败，请检查上方错误信息。${NC}"; if [ "${NON_INTERACTIVE:-false}" != true ]; then read -r -p "按回车键退出..."; fi; exit 1' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/backend/.env"
ENV_EXAMPLE="$SCRIPT_DIR/backend/.env.example"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

echo -e "${CYAN}${BOLD}================================${NC}"
echo -e "${CYAN}${BOLD}  WenFlow Docker 一键启动      ${NC}"
echo -e "${CYAN}${BOLD}================================${NC}"
echo ""

# ==========================================
# 前置检查
# ==========================================

if ! command -v docker &>/dev/null; then
    echo -e "${RED}错误: 未检测到 Docker，请先安装 Docker${NC}"
    echo "  https://docs.docker.com/get-docker/"
    exit 1
fi

if ! docker compose version &>/dev/null; then
    echo -e "${RED}错误: docker compose 不可用，需要 Docker Compose v2+${NC}"
    exit 1
fi

# ==========================================
# 1. 确保 .env 存在
# ==========================================

if [ ! -f "$ENV_FILE" ]; then
    if [ -f "$ENV_EXAMPLE" ]; then
        (umask 077; cp "$ENV_EXAMPLE" "$ENV_FILE")
        echo -e "${GREEN}> 已从 .env.example 创建 backend/.env${NC}"
        echo ""
    else
        echo -e "${RED}错误: backend/.env.example 不存在${NC}"
        exit 1
    fi
fi
chmod 600 "$ENV_FILE"

# ==========================================
# 辅助函数
# ==========================================

get_env() {
    local key="$1"
    grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -1 | sed 's/^[^=]*=//'
}

set_env() {
    local key="$1"
    local value="$2"
    local tmp
    # 不再用 sed 直接替换：密钥/URL 里的 |、&、反斜杠会被 sed 当语法。
    # awk 通过 ENVIRON 取字面值，避免转义；写完保持 600 权限。
    tmp="$(mktemp "${ENV_FILE}.XXXXXX" 2>/dev/null)" || {
        echo -e "${RED}> 无法创建临时文件写入 ${ENV_FILE}${NC}" >&2
        return 1
    }
    if ! KEY="$key" VALUE="$value" awk '
        BEGIN { prefix = ENVIRON["KEY"] "="; printed = 0 }
        index($0, prefix) == 1 {
            if (!printed) { print ENVIRON["KEY"] "=" ENVIRON["VALUE"]; printed = 1 }
            next
        }
        { print }
        END { if (!printed) print ENVIRON["KEY"] "=" ENVIRON["VALUE"] }
    ' "$ENV_FILE" > "$tmp"; then
        rm -f "$tmp"
        echo -e "${RED}> 写入 ${ENV_FILE} 失败${NC}" >&2
        return 1
    fi
    mv "$tmp" "$ENV_FILE"
    chmod 600 "$ENV_FILE" 2>/dev/null || true
}

generate_secret() {
    if command -v openssl &>/dev/null; then
        openssl rand -base64 48 2>/dev/null
    elif [ -r /dev/urandom ]; then
        head -c 48 /dev/urandom 2>/dev/null | base64 2>/dev/null
    elif command -v node &>/dev/null; then
        node -e "process.stdout.write(require('crypto').randomBytes(48).toString('base64'))"
    else
        echo "" # 不退回时间戳弱随机；由调用方判定失败并退出
    fi
}

generate_encryption_key() {
    if command -v openssl &>/dev/null; then
        openssl rand -base64 32 2>/dev/null
    elif [ -r /dev/urandom ]; then
        head -c 32 /dev/urandom 2>/dev/null | base64 2>/dev/null
    elif command -v node &>/dev/null; then
        node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))"
    else
        echo ""
    fi
}

generate_admin_password() {
    local raw
    raw=$(generate_encryption_key | tr -dc 'A-Za-z0-9' | head -c 12)
    if [ "${#raw}" -ne 12 ]; then
        return 1
    fi
    printf 'Wf26%saA9' "$raw"
}

print_generated_admin_password() {
    local admin_name
    admin_name=$(get_env "INIT_ADMIN_NAME")
    [ -z "$admin_name" ] && admin_name="admin"
    echo -e "${YELLOW}> 首次自动生成的管理员凭据（已写入 backend/.env，请及时修改或妥善保存）:${NC}"
    echo -e "    用户名: ${admin_name}"
    echo -e "    密  码: ${GENERATED_ADMIN_PWD}"
}

is_placeholder() {
    local val="$1"
    [ -z "$val" ] && return 0
    for p in "sk-your-api-key" "your-api-key"; do
        [ "$val" = "$p" ] && return 0
    done
    return 1
}

port_in_use() {
    local port="$1"
    (echo >/dev/tcp/127.0.0.1/$port) 2>/dev/null && return 0
    case "$(uname -s)" in
        Linux)                   ss -tlnp 2>/dev/null | grep -q ":$port\b" && return 0 ;;
        Darwin)                  lsof -iTCP -sTCP:LISTEN -nP 2>/dev/null | grep -q ":$port " && return 0 ;;
        MINGW*|MSYS*|CYGWIN*)    netstat -ano 2>/dev/null | grep -q ":$port " && return 0 ;;
    esac
    return 1
}

# ==========================================
# 判断交互模式
# ==========================================

NON_INTERACTIVE=false
if [ -n "${JWT_SECRET:-}" ] || [ -n "${AI_API_KEY:-}" ] || [ -n "${INIT_ADMIN_PASSWORD:-}" ]; then
    NON_INTERACTIVE=true
    echo -e "${YELLOW}> 检测到环境变量传入，跳过交互提示${NC}"
    echo ""
fi

# ==========================================
# 2. 安全密钥（自动补齐，免手工生成）
# ==========================================

JWT=$(get_env "JWT_SECRET")
if [ ${#JWT} -lt 32 ]; then
    if [ -n "${JWT_SECRET:-}" ]; then
        JWT="$JWT_SECRET"
    else
        JWT=$(generate_secret)
        if [ -z "$JWT" ]; then
            echo -e "${RED}> 无法安全生成 JWT_SECRET（需要 openssl、/dev/urandom 或 node）${NC}"
            exit 1
        fi
        echo -e "${GREEN}> 已自动生成 JWT_SECRET${NC}"
    fi
    set_env "JWT_SECRET" "$JWT"
fi
echo -e "${GREEN}> JWT_SECRET: 已配置${NC}"

ENCRYPTION_KEYS=$(get_env "SECRET_ENCRYPTION_KEYS")
if [ -z "$ENCRYPTION_KEYS" ] || echo "$ENCRYPTION_KEYS" | grep -qE '^v[0-9]+:$'; then
    if [ -n "${SECRET_ENCRYPTION_KEYS:-}" ]; then
        set_env "SECRET_ENCRYPTION_CURRENT_KEY_ID" "${SECRET_ENCRYPTION_CURRENT_KEY_ID:-v1}"
        set_env "SECRET_ENCRYPTION_KEYS" "$SECRET_ENCRYPTION_KEYS"
    else
        ENCRYPTION_KEY=$(generate_encryption_key)
        if [ -z "$ENCRYPTION_KEY" ]; then
            echo -e "${RED}> 无法生成数据库 Secret 加密密钥${NC}"
            exit 1
        fi
        set_env "SECRET_ENCRYPTION_CURRENT_KEY_ID" "v1"
        set_env "SECRET_ENCRYPTION_KEYS" "v1:${ENCRYPTION_KEY}"
        echo -e "${GREEN}> 已自动生成数据库加密密钥环${NC}"
    fi
fi

# ==========================================
# 3. 初始管理员与可选 AI 配置
# ==========================================

AI_KEY=$(get_env "AI_API_KEY")
if is_placeholder "$AI_KEY"; then
    set_env "AI_API_KEY" ""
    AI_KEY=""
    if [ "$NON_INTERACTIVE" = true ] && [ -n "${AI_API_KEY:-}" ]; then
        AI_KEY="$AI_API_KEY"
        set_env "AI_API_KEY" "$AI_KEY"
    elif [ "$NON_INTERACTIVE" != true ]; then
        echo ""
        echo -e "${CYAN}> 模型接入配置（推荐在启动后登录 /admin 后台界面完成，回车可直接跳过）${NC}"
        read -r -p "  AI_API_KEY (回车跳过，无 Key 启动): " input
        if [ -n "$input" ]; then
            AI_KEY="$input"
            set_env "AI_API_KEY" "$AI_KEY"
        fi
    fi
fi

AI_KEY_FINAL=$(get_env "AI_API_KEY")
if is_placeholder "$AI_KEY_FINAL"; then
    echo -e "${YELLOW}> AI_API_KEY: 未配置（将无 Key 启动，请在 /admin 管理后台配置模型）${NC}"
    # 清理未配置时的示例默认值，让后台界面直接进入引导配置态
    case "$(get_env "AI_MODEL")" in
        deepseek-v4.1-flash|deepseek-flash|deepseek-v4-pro|deepseek-chat|deepseek-reasoner) set_env "AI_MODEL" "" ;;
    esac
    [ "$(get_env "AI_API_URL")" = "https://api.deepseek.com" ] && set_env "AI_API_URL" ""
else
    echo -e "${GREEN}> AI_API_KEY: 已配置${NC}"
    if [ "$NON_INTERACTIVE" != true ]; then
        CURRENT=$(get_env "AI_API_URL")
        read -r -p "  AI_API_URL (OpenAI 兼容地址) [${CURRENT:-https://api.openai.com/v1}]: " input
        if [ -n "$input" ]; then
            set_env "AI_API_URL" "$input"
        elif [ -z "$CURRENT" ]; then
            set_env "AI_API_URL" "https://api.openai.com/v1"
        fi

        CURRENT=$(get_env "AI_MODEL")
        read -r -p "  AI_MODEL (默认对话模型，可留空进后台再选) [$CURRENT]: " input
        [ -n "$input" ] && set_env "AI_MODEL" "$input"
    fi
fi

GENERATED_ADMIN_PWD=""
if [ "$NON_INTERACTIVE" != true ]; then
    echo ""
    CURRENT=$(get_env "INIT_ADMIN_NAME")
    [ -z "$CURRENT" ] && CURRENT="admin"
    read -r -p "  初始管理员用户名 [$CURRENT]: " input
    [ -n "$input" ] && set_env "INIT_ADMIN_NAME" "$input"

    EXISTING_ADMIN_PWD=$(get_env "INIT_ADMIN_PASSWORD")
    if [ -z "$EXISTING_ADMIN_PWD" ]; then
        read -r -p "  初始管理员密码（>=12 位含大小写+数字；回车 = 自动生成）: " input
        if [ -n "$input" ]; then
            set_env "INIT_ADMIN_PASSWORD" "$input"
        else
            # 生产容器（NODE_ENV=production）留空不会创建管理员，自动生成强口令避免锁在门外
            GENERATED_ADMIN_PWD=$(generate_admin_password) || {
                echo -e "${RED}> 无法安全生成初始管理员口令（需要 openssl、/dev/urandom 或 node）${NC}" >&2
                exit 1
            }
            set_env "INIT_ADMIN_PASSWORD" "$GENERATED_ADMIN_PWD"
            echo -e "${GREEN}> 已自动生成初始管理员强口令${NC}"
            print_generated_admin_password
        fi
    fi
    echo ""
else
    # 非交互模式同样不能留空：生产镜像会跳过创建管理员，导致首次部署无账号可登录。
    EXISTING_ADMIN_PWD=$(get_env "INIT_ADMIN_PASSWORD")
    if [ -z "$EXISTING_ADMIN_PWD" ]; then
        if [ -n "${INIT_ADMIN_PASSWORD:-}" ]; then
            set_env "INIT_ADMIN_PASSWORD" "$INIT_ADMIN_PASSWORD"
            echo -e "${GREEN}> 非交互模式已使用环境变量 INIT_ADMIN_PASSWORD（写入 backend/.env，不回显）${NC}"
        else
            GENERATED_ADMIN_PWD=$(generate_admin_password) || {
                echo -e "${RED}> 无法安全生成初始管理员口令（需要 openssl、/dev/urandom 或 node）${NC}" >&2
                exit 1
            }
            set_env "INIT_ADMIN_PASSWORD" "$GENERATED_ADMIN_PWD"
            echo -e "${GREEN}> 非交互模式已自动配置初始管理员强口令（首次登录后请及时修改）${NC}"
            # 生成后立刻输出一次：即使随后镜像构建/健康检查失败退出，管理员仍能拿到首次登录凭据。
            print_generated_admin_password
        fi
    elif [ -n "${INIT_ADMIN_PASSWORD:-}" ] && [ "$INIT_ADMIN_PASSWORD" != "$EXISTING_ADMIN_PWD" ]; then
        echo -e "${YELLOW}> 环境变量 INIT_ADMIN_PASSWORD 与 backend/.env 已有值不同；保留已有口令，如需更换请直接编辑 backend/.env${NC}"
    fi
fi

# ==========================================
# 8. 配置摘要
# ==========================================

echo ""
echo -e "${BOLD}────────── 配置摘要 ──────────${NC}"

AI_FINAL=$(get_env "AI_API_KEY")
if is_placeholder "$AI_FINAL"; then
    AI_STATUS="${YELLOW}警告${NC}"
else
    AI_STATUS="${GREEN}已配置${NC}"
fi

JWT_FINAL=$(get_env "JWT_SECRET")
if [ ${#JWT_FINAL} -ge 32 ]; then
    JWT_STATUS="${GREEN}已配置${NC}"
else
    JWT_STATUS="${RED}无效${NC}"
fi

printf "  %-20s %b\n" "JWT_SECRET" "$JWT_STATUS"
printf "  %-20s %b\n" "Secret 加密 Keyring" "${GREEN}已配置${NC}"
printf "  %-20s %b\n" "AI_API_KEY" "$AI_STATUS"
printf "  %-20s %s\n" "AI_API_URL" "$(get_env "AI_API_URL")"
printf "  %-20s %s\n" "AI_MODEL" "$(get_env "AI_MODEL")"
printf "  %-20s %s\n" "管理员" "$(get_env "INIT_ADMIN_NAME")"

if [ ${#JWT_FINAL} -lt 32 ]; then
    echo ""
    echo -e "${RED}JWT_SECRET 无效，后端将拒绝启动。请重新运行此脚本。${NC}"
    exit 1
fi

# ==========================================
# 9. 端口检测
# ==========================================

NGINX_PORT="${NGINX_PORT:-80}"

if [ "$NON_INTERACTIVE" != true ]; then
    echo ""

    if port_in_use "$NGINX_PORT"; then
        echo -e "${YELLOW}> 端口 ${NGINX_PORT} 已被占用${NC}"
        read -r -p "  nginx 端口 (回车 = 8080): " input
        NGINX_PORT="${input:-8080}"
        echo ""
    else
        echo -e "${GREEN}> 端口 ${NGINX_PORT} 可用${NC}"
    fi

fi

LOCAL_FRONTEND_URL="http://localhost"
if [ "$NGINX_PORT" != "80" ]; then
    LOCAL_FRONTEND_URL="http://localhost:${NGINX_PORT}"
fi
CONFIGURED_FRONTEND_URL="${FRONTEND_URL:-$(get_env FRONTEND_URL)}"
case "$CONFIGURED_FRONTEND_URL" in
    ""|http://localhost:5173) CONFIGURED_FRONTEND_URL="$LOCAL_FRONTEND_URL" ;;
esac
CONFIGURED_CORS_ORIGIN="${CORS_ORIGIN:-$(get_env CORS_ORIGIN)}"
case "$CONFIGURED_CORS_ORIGIN" in
    ""|http://localhost:5173) CONFIGURED_CORS_ORIGIN="$CONFIGURED_FRONTEND_URL" ;;
esac
set_env "FRONTEND_URL" "$CONFIGURED_FRONTEND_URL"
set_env "CORS_ORIGIN" "$CONFIGURED_CORS_ORIGIN"
chmod 600 "$ENV_FILE"

export NGINX_PORT

# ==========================================
# 10. 构建并启动
# ==========================================

echo ""
echo -e "${CYAN}${BOLD}> 构建并启动 Docker 容器...${NC}"
echo ""
# 先停掉本项目已有容器再重建：后端运行时持有 SQLite，若 migrate 因 .env/镜像变化被重建，
# 会与在跑的后端抢锁并报 database is locked。down 不删除数据卷；这里只停本项目容器/网络。
docker compose down --remove-orphans
docker compose up -d --build

# ==========================================
# 11. 等待后端就绪
# ==========================================

echo ""
printf "> 等待后端就绪（经 nginx :%s/readyz）" "$NGINX_PORT"

BACKEND_READY=false
for i in $(seq 1 30); do
    if curl -sf "http://localhost:${NGINX_PORT}/readyz" >/dev/null 2>&1; then
        BACKEND_READY=true
        break
    fi
    printf "."
    sleep 2
done

if [ "$BACKEND_READY" != "true" ]; then
    echo ""
    echo -e "${RED}> 后端未在预期时间内就绪，启动失败${NC}"
    echo -e "  排查日志: docker compose logs backend"
    exit 1
fi
echo ""
echo -e "${GREEN}> 后端已就绪${NC}"

# ==========================================
# 12. 完成
# ==========================================

if [ "$NGINX_PORT" = "80" ]; then
    ACCESS_URL="http://localhost"
else
    ACCESS_URL="http://localhost:${NGINX_PORT}"
fi

AI_READY_IN_APP=$(curl -sf "http://localhost:${NGINX_PORT}/readyz" 2>/dev/null | grep -o '"aiConfiguration":"ok"' || true)

echo ""
echo -e "${GREEN}${BOLD}================================${NC}"
echo -e "${GREEN}${BOLD}  WenFlow 启动完成              ${NC}"
echo -e "${GREEN}${BOLD}================================${NC}"
echo ""
echo -e "  用户前台   ${CYAN}${ACCESS_URL}${NC}"
echo -e "  管理后台   ${CYAN}${ACCESS_URL}/admin${NC}"
echo -e "  就绪检查   ${CYAN}${ACCESS_URL}/readyz${NC}"
if [ -n "$GENERATED_ADMIN_PWD" ]; then
    echo ""
    echo -e "  ${YELLOW}首次自动生成的管理员凭据（请登录后及时修改或妥善保存）:${NC}"
    echo -e "    用户名: $(get_env "INIT_ADMIN_NAME")"
    echo -e "    密  码: ${GENERATED_ADMIN_PWD}"
fi
if [ -z "$AI_READY_IN_APP" ]; then
    echo ""
    echo -e "  ${YELLOW}下一步: 打开 ${ACCESS_URL}/admin 登录后台，按欢迎引导填写 LLM 地址与 API Key 即可使用。${NC}"
fi
echo ""
echo "管理命令:"
echo "  docker compose logs -f      # 查看日志"
echo "  docker compose down         # 停止并清理容器"
echo "  docker compose restart      # 重启服务"
echo ""

if [ "${NON_INTERACTIVE:-false}" != true ]; then
    read -r -p "按回车键退出..."
fi

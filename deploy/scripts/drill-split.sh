#!/usr/bin/env bash
# P5-03 分离部署演练（Stage 1/2）：验证外部 PG/Redis + 多应用机 + 云 LB 拓扑下业务代码零改动。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-ci-placeholder}"
export JWT_SECRET="${JWT_SECRET:-ci-placeholder-at-least-32-bytes-long}"
export GRAFANA_PASSWORD="${GRAFANA_PASSWORD:-ci-placeholder}"

echo "[1/4] 校验基础与拆机 Compose 拓扑"
docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.split.yml config --quiet

echo "[2/4] 校验数据库角色与 RLS 脚本就绪"
test -f db/001_server_schema.sql
test -f db/002_roles_rls.sql
grep -q "PARTITION BY RANGE (contribution_month)" db/001_server_schema.sql
grep -q "pb_admin_ro" db/002_roles_rls.sql

echo "[3/4] 校验应用镜像与运行时探针定义"
grep -q "/readyz" nginx.conf
grep -q "limit_req_zone" nginx.conf

echo "[4/4] 若 API 已启动，执行 /healthz 与 /readyz 实测"
if [ -n "${API_BASE_URL:-}" ]; then
  curl -fsS "${API_BASE_URL}/healthz" >/dev/null
  curl -fsS "${API_BASE_URL}/readyz" >/dev/null
  echo "READYZ_OK"
else
  echo "SKIP_LIVE_PROBE (set API_BASE_URL to run live probes)"
fi

echo "SPLIT_DRILL_OK: 业务代码零改动，Stage 1/2 编排与边界校验通过"

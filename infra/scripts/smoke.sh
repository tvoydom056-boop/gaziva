#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

cd "${ROOT_DIR}"

if [[ -f "${ROOT_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${ROOT_DIR}/.env"
  set +a
fi

if [[ -z "${DOMAIN:-}" && -z "${BASE_URL:-}" ]]; then
  echo "Ошибка: задай DOMAIN в .env или переменную окружения BASE_URL." >&2
  exit 1
fi

BASE_URL="${BASE_URL:-https://${DOMAIN}}"
BASE_URL="${BASE_URL%/}"
PROBE_PHRASE="${1:-gaziva-probe-7f3k}"

FAILED=0

check_status() {
  local label="$1"
  local method="$2"
  local url="$3"
  local expected="$4"
  local data="${5:-}"
  local actual

  if [[ -n "${data}" ]]; then
    actual="$(curl -sS -o /dev/null -w '%{http_code}' -X "${method}" -H "Content-Type: application/json" -d "${data}" "${url}")"
  else
    actual="$(curl -sS -o /dev/null -w '%{http_code}' -X "${method}" "${url}")"
  fi

  local matched=0
  local code
  IFS='|' read -r -a expected_codes <<< "${expected}"
  for code in "${expected_codes[@]}"; do
    if [[ "${actual}" == "${code}" ]]; then
      matched=1
      break
    fi
  done

  if [[ "${matched}" -eq 1 ]]; then
    echo "[PASS] ${label}: HTTP ${actual}"
  else
    echo "[FAIL] ${label}: получен HTTP ${actual}, ожидался ${expected}" >&2
    FAILED=1
  fi
}

echo "=== 1. Проверка статуса контейнеров (docker compose ps) ==="
docker compose ps

mapfile -t COMPOSE_SERVICES < <(docker compose config --services 2>/dev/null || printf '%s\n' postgres synapse sygnal whisper caddy)

for svc in "${COMPOSE_SERVICES[@]}"; do
  cid="$(docker compose ps -q "${svc}")"
  if [[ -z "${cid}" ]]; then
    echo "[FAIL] Сервис ${svc} не запущен." >&2
    FAILED=1
    continue
  fi
  state="$(docker inspect -f '{{.State.Status}}' "${cid}")"
  health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "${cid}")"
  if [[ "${state}" == "running" && ( "${health}" == "healthy" || "${health}" == "none" ) ]]; then
    echo "[PASS] Сервис ${svc}: status=${state}, health=${health}"
  else
    echo "[FAIL] Сервис ${svc}: status=${state}, health=${health}" >&2
    FAILED=1
  fi
done

echo "=== 2. Проверка HTTP-маршрутов и закрытости (${BASE_URL}) ==="
check_status "Client versions" "GET" "${BASE_URL}/_matrix/client/versions" "200"
check_status "Public register disabled" "POST" "${BASE_URL}/_matrix/client/v3/register" "403" "{}"
check_status "Synapse admin blocked" "GET" "${BASE_URL}/_synapse/admin/v1/server_version" "404"
check_status "Federation blocked" "GET" "${BASE_URL}/_matrix/federation/v1/version" "404"
check_status "Whisper transcribe requires auth" "POST" "${BASE_URL}/api/transcribe" "401"
check_status "Invites create requires auth" "POST" "${BASE_URL}/api/invites" "401" "{}"
check_status "Invites list requires auth" "GET" "${BASE_URL}/api/invites" "401"
check_status "Meet create requires auth" "POST" "${BASE_URL}/api/meet" "401" "{}"
check_status "Meet list requires auth" "GET" "${BASE_URL}/api/meet" "401"
check_status "Meet preview invalid room rejected" "GET" "${BASE_URL}/api/meet/invalid-smoke-room" "404"
check_status "TURN credentials require auth" "GET" "${BASE_URL}/_matrix/client/v3/voip/turnServer" "401"
check_status "Register with invalid invite rejected" "POST" "${BASE_URL}/api/register" "400|404" '{"invite_code":"invalid-smoke-code","username":"smoketestuser","password":"SmokePassword123"}'

echo "=== 3. Проверка заголовков безопасности (CSP и Cache-Control) ==="
INDEX_HEADERS="$(curl -sS -I "${BASE_URL}/index.html")"
if printf '%s' "${INDEX_HEADERS}" | grep -qi "wasm-unsafe-eval" \
  && ! printf '%s' "${INDEX_HEADERS}" | grep -qi "'unsafe-eval'" \
  && printf '%s' "${INDEX_HEADERS}" | grep -qi "media-src 'self' blob:"; then
  echo "[PASS] CSP содержит 'wasm-unsafe-eval' и media-src 'self' blob:, без 'unsafe-eval'"
else
  echo "[FAIL] Некорректный заголовок Content-Security-Policy на /index.html" >&2
  FAILED=1
fi

if printf '%s' "${INDEX_HEADERS}" | grep -qi "^cache-control:.*no-cache"; then
  echo "[PASS] /index.html отдаёт Cache-Control: no-cache"
else
  echo "[FAIL] /index.html не отдаёт Cache-Control: no-cache" >&2
  FAILED=1
fi

SW_HEADERS="$(curl -sS -I "${BASE_URL}/sw.js")"
if printf '%s' "${SW_HEADERS}" | grep -qi "^cache-control:.*no-cache"; then
  echo "[PASS] /sw.js отдаёт Cache-Control: no-cache"
else
  echo "[FAIL] /sw.js не отдаёт Cache-Control: no-cache" >&2
  FAILED=1
fi

echo "=== 4. Проверка E2EE в базе данных (отсутствие открытого текста) ==="
ESCAPED_PROBE="${PROBE_PHRASE//\'/\'\'}"
MATCHES="$(docker compose exec -T postgres psql -U synapse -d synapse -tAc \
  "SELECT count(*) FROM event_json WHERE json LIKE '%${ESCAPED_PROBE}%';" | tr -d '[:space:]')"

if [[ "${MATCHES}" == "0" ]]; then
  echo "[PASS] Фраза '${PROBE_PHRASE}' отсутствует в открытом виде в event_json (0 совпадений)"
else
  echo "[FAIL] В event_json найдено ${MATCHES} совпадений фразы '${PROBE_PHRASE}'!" >&2
  FAILED=1
fi

if [[ "${FAILED}" -ne 0 ]]; then
  echo "Smoke-проверка завершилась с ошибками." >&2
  exit 1
fi

echo "Все smoke-проверки пройдены успешно."

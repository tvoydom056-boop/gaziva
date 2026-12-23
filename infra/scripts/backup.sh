#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

cd "${ROOT_DIR}"

mkdir -p backups
chmod 700 backups

ts="$(date +%F)"
DB_DUMP="backups/db-${ts}.dump"
CONF_ARCHIVE="backups/conf-${ts}.tgz"

shopt -s nullglob
SIGNING_KEYS=(infra/synapse/*.signing.key)
shopt -u nullglob

if [[ "${#SIGNING_KEYS[@]}" -eq 0 ]]; then
  echo "Ошибка: не найден ключ подписи Synapse (infra/synapse/*.signing.key)." >&2
  echo "Без signing.key бэкап невозможно корректно восстановить." >&2
  exit 1
fi

REQUIRED_PATHS=(
  "infra/synapse/homeserver.yaml"
  "infra/sygnal/sygnal.yaml"
  "infra/sygnal/secrets"
  ".env"
)

for path in "${REQUIRED_PATHS[@]}"; do
  if [[ ! -e "${path}" ]]; then
    echo "Ошибка: отсутствует обязательный путь для бэкапа: ${path}" >&2
    exit 1
  fi
done

echo "[1/3] Создание дампа PostgreSQL -> ${DB_DUMP}"
docker compose exec -T postgres pg_dump -U synapse -Fc synapse > "${DB_DUMP}"

TAR_ITEMS=(
  "${SIGNING_KEYS[@]}"
  "infra/synapse/homeserver.yaml"
  "infra/sygnal/sygnal.yaml"
  "infra/sygnal/secrets"
  ".env"
)

if [[ -f "infra/synapse/log.config" ]]; then
  TAR_ITEMS+=("infra/synapse/log.config")
fi

echo "[2/3] Архивация ключей и конфигураций -> ${CONF_ARCHIVE}"
tar czf "${CONF_ARCHIVE}" "${TAR_ITEMS[@]}"

echo "[3/3] Ротация бэкапов старше 14 дней"
find backups -maxdepth 1 -type f -mtime +14 -delete

echo "Бэкап завершён: ${DB_DUMP}, ${CONF_ARCHIVE}"

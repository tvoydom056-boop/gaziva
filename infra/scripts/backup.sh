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
MEDIA_ARCHIVE="backups/media-${ts}.tgz"
BACKUP_MEDIA_STORE="${BACKUP_MEDIA_STORE:-1}"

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

echo "[1/4] Создание дампа PostgreSQL -> ${DB_DUMP}"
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

echo "[2/4] Архивация ключей и конфигураций -> ${CONF_ARCHIVE}"
tar czf "${CONF_ARCHIVE}" "${TAR_ITEMS[@]}"

CREATED_FILES=("${DB_DUMP}" "${CONF_ARCHIVE}")

if [[ "${BACKUP_MEDIA_STORE}" == "1" ]]; then
  if [[ -d "infra/synapse/media_store" ]] && [[ -n "$(ls -A infra/synapse/media_store 2>/dev/null)" ]]; then
    echo "[3/4] Архивация медиа-хранилища Synapse (зашифрованные вложения и голосовые) -> ${MEDIA_ARCHIVE}"
    tar czf "${MEDIA_ARCHIVE}" infra/synapse/media_store
    CREATED_FILES+=("${MEDIA_ARCHIVE}")
  else
    echo "[3/4] Пропуск медиа-хранилища: infra/synapse/media_store отсутствует или пуста."
  fi
else
  echo "[3/4] Пропуск медиа-хранилища (BACKUP_MEDIA_STORE=${BACKUP_MEDIA_STORE})."
fi

echo "[4/4] Ротация бэкапов старше 14 дней"
find backups -maxdepth 1 -type f -mtime +14 -delete

echo "Бэкап завершён: ${CREATED_FILES[*]}"

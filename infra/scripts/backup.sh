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
API_ARCHIVE="backups/api-${ts}.tgz"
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

echo "[1/5] Создание дампа PostgreSQL -> ${DB_DUMP}"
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

echo "[2/5] Архивация ключей и конфигураций -> ${CONF_ARCHIVE}"
tar czf "${CONF_ARCHIVE}" "${TAR_ITEMS[@]}"

CREATED_FILES=("${DB_DUMP}" "${CONF_ARCHIVE}")

if [[ -d "data/api" ]] && [[ -n "$(ls -A data/api 2>/dev/null)" ]]; then
  echo "[3/5] Архивация базы инвайтов (./data/api/invites.db) -> ${API_ARCHIVE}"
  if [[ -f "data/api/invites.db" ]] && [[ -n "$(docker compose ps -q whisper 2>/dev/null)" ]]; then
    API_TMP_DIR="$(mktemp -d)"
    mkdir -p "${API_TMP_DIR}/data/api"
    if docker compose exec -T whisper python -c "import sqlite3, sys; src = sqlite3.connect('/data/invites.db'); dst = sqlite3.connect('/tmp/invites-backup.db'); src.backup(dst); dst.close(); src.close(); data = open('/tmp/invites-backup.db', 'rb').read(); import os; os.unlink('/tmp/invites-backup.db'); sys.stdout.buffer.write(data)" > "${API_TMP_DIR}/data/api/invites.db"; then
      tar czf "${API_ARCHIVE}" -C "${API_TMP_DIR}" data/api
      rm -rf "${API_TMP_DIR}"
    else
      rm -rf "${API_TMP_DIR}"
      tar czf "${API_ARCHIVE}" data/api
    fi
  else
    tar czf "${API_ARCHIVE}" data/api
  fi
  CREATED_FILES+=("${API_ARCHIVE}")
else
  echo "[3/5] Пропуск базы инвайтов: ./data/api отсутствует или пуста."
fi

if [[ "${BACKUP_MEDIA_STORE}" == "1" ]]; then
  if [[ -d "infra/synapse/media_store" ]] && [[ -n "$(ls -A infra/synapse/media_store 2>/dev/null)" ]]; then
    echo "[4/5] Архивация медиа-хранилища Synapse (зашифрованные вложения и голосовые) -> ${MEDIA_ARCHIVE}"
    tar czf "${MEDIA_ARCHIVE}" infra/synapse/media_store
    CREATED_FILES+=("${MEDIA_ARCHIVE}")
  else
    echo "[4/5] Пропуск медиа-хранилища: infra/synapse/media_store отсутствует или пуста."
  fi
else
  echo "[4/5] Пропуск медиа-хранилища (BACKUP_MEDIA_STORE=${BACKUP_MEDIA_STORE})."
fi

echo "[5/5] Ротация бэкапов старше 14 дней"
find backups -maxdepth 1 -type f -mtime +14 -delete

echo "Бэкап завершён: ${CREATED_FILES[*]}"

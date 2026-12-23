#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

if [[ $# -ne 1 || -z "${1}" ]]; then
  echo "Использование: $0 <username>" >&2
  echo "Пример: $0 ivan" >&2
  exit 1
fi

USERNAME="$1"

cd "${ROOT_DIR}"

# Пароль запрашивается интерактивно, чтобы не светить его в истории команд и списке процессов
docker compose exec synapse register_new_matrix_user \
  -c /data/homeserver.yaml \
  -u "${USERNAME}" \
  --no-admin \
  http://localhost:8008

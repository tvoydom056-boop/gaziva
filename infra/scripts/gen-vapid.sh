#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
SECRETS_DIR="${ROOT_DIR}/infra/sygnal/secrets"
KEY_FILE="${SECRETS_DIR}/vapid_private.pem"

FORCE=0
if [[ "${1:-}" == "--force" ]]; then
  FORCE=1
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "Ошибка: требуется установленный openssl." >&2
  exit 1
fi

mkdir -p "${SECRETS_DIR}"
chmod 700 "${SECRETS_DIR}"

if [[ -f "${KEY_FILE}" && "${FORCE}" -ne 1 ]]; then
  echo "Ключ уже существует: ${KEY_FILE}" >&2
  echo "Перезапись сломает активные Web Push подписки. Для перегенерации запусти с флагом --force." >&2
  exit 1
fi

openssl ecparam -name prime256v1 -genkey -noout -out "${KEY_FILE}"
chmod 600 "${KEY_FILE}"

PUB_KEY="$(openssl ec -in "${KEY_FILE}" -pubout -outform DER 2>/dev/null \
  | tail -c 65 \
  | base64 \
  | tr '/+' '_-' \
  | tr -d '=\r\n')"

if [[ "${#PUB_KEY}" -ne 87 ]]; then
  echo "Ошибка: неожиданная длина публичного VAPID-ключа (${#PUB_KEY}, ожидалось 87)." >&2
  exit 1
fi

echo "Приватный ключ сохранён (chmod 600): ${KEY_FILE}"
echo "Добавь в .env (и в VITE_VAPID_PUBLIC_KEY при сборке клиента):"
echo "VAPID_PUBLIC_KEY=${PUB_KEY}"

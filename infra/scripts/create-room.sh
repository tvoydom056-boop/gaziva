#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"

for cmd in curl jq; do
  if ! command -v "${cmd}" >/dev/null 2>&1; then
    echo "Ошибка: требуется установленная утилита '${cmd}'." >&2
    exit 1
  fi
done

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

TOKEN_A=""
TOKEN_B=""

cleanup() {
  if [[ -n "${TOKEN_A}" ]]; then
    curl -fsS -X POST "${BASE_URL}/_matrix/client/v3/logout" \
      -H "Authorization: Bearer ${TOKEN_A}" \
      -H "Content-Type: application/json" \
      -d '{}' >/dev/null 2>&1 || true
  fi
  if [[ -n "${TOKEN_B}" ]]; then
    curl -fsS -X POST "${BASE_URL}/_matrix/client/v3/logout" \
      -H "Authorization: Bearer ${TOKEN_B}" \
      -H "Content-Type: application/json" \
      -d '{}' >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

read -r -p "Логин пользователя A (создатель комнаты): " USER_A
read -r -s -p "Пароль пользователя A: " PASS_A
echo

read -r -p "Логин пользователя B (собеседник): " USER_B
read -r -s -p "Пароль пользователя B: " PASS_B
echo

if [[ -z "${USER_A}" || -z "${PASS_A}" || -z "${USER_B}" || -z "${PASS_B}" ]]; then
  echo "Ошибка: логины и пароли обоих пользователей обязательны." >&2
  exit 1
fi

login_user() {
  local username="$1"
  local password="$2"
  local payload
  payload="$(jq -n \
    --arg u "${username}" \
    --arg p "${password}" \
    '{
      type: "m.login.password",
      identifier: { type: "m.id.user", user: $u },
      password: $p,
      initial_device_display_name: "gaziva-bootstrap-tmp"
    }')"

  curl -fsS -X POST "${BASE_URL}/_matrix/client/v3/login" \
    -H "Content-Type: application/json" \
    -d "${payload}"
}

echo "Вход под пользователем A..."
RESP_A="$(login_user "${USER_A}" "${PASS_A}")"
TOKEN_A="$(printf '%s' "${RESP_A}" | jq -er '.access_token')"
MXID_A="$(printf '%s' "${RESP_A}" | jq -er '.user_id')"

echo "Вход под пользователем B..."
RESP_B="$(login_user "${USER_B}" "${PASS_B}")"
TOKEN_B="$(printf '%s' "${RESP_B}" | jq -er '.access_token')"
MXID_B="$(printf '%s' "${RESP_B}" | jq -er '.user_id')"

unset PASS_A PASS_B

echo "Создание зашифрованной комнаты (${MXID_A} -> ${MXID_B})..."
CREATE_PAYLOAD="$(jq -n \
  --arg invitee "${MXID_B}" \
  '{
    preset: "private_chat",
    is_direct: true,
    name: "Gaziva",
    invite: [$invitee],
    initial_state: [
      {
        type: "m.room.encryption",
        state_key: "",
        content: {
          algorithm: "m.megolm.v1.aes-sha2"
        }
      }
    ],
    power_level_content_override: {
      invite: 100,
      kick: 100,
      ban: 100
    }
  }')"

ROOM_RESP="$(curl -fsS -X POST "${BASE_URL}/_matrix/client/v3/createRoom" \
  -H "Authorization: Bearer ${TOKEN_A}" \
  -H "Content-Type: application/json" \
  -d "${CREATE_PAYLOAD}")"
ROOM_ID="$(printf '%s' "${ROOM_RESP}" | jq -er '.room_id')"

ENCODED_ROOM_ID="$(jq -rn --arg r "${ROOM_ID}" '$r | @uri')"

echo "Принятие приглашения пользователем B (${MXID_B})..."
curl -fsS -X POST "${BASE_URL}/_matrix/client/v3/rooms/${ENCODED_ROOM_ID}/join" \
  -H "Authorization: Bearer ${TOKEN_B}" \
  -H "Content-Type: application/json" \
  -d '{}' >/dev/null

echo "Готово! Временные сессии будут завершены автоматически."
echo "room_id=${ROOM_ID}"

# Gaziva

**Gaziva** — личный защищённый веб-мессенджер (PWA) на двоих поверх открытого протокола **Matrix**.
Интерфейс написан на React + TypeScript + `matrix-js-sdk` (Rust Crypto / WASM), серверная часть — изолированный стек Docker Compose: **Synapse + PostgreSQL 16 + Sygnal (Web Push) + Caddy 2**.

## Ключевые меры безопасности

- **Закрытый сервер:** публичная регистрация (`enable_registration: false`), гостевой доступ, публичный каталог комнат, каталог пользователей и URL-превью полностью отключены.
- **Без федерации:** `federation_domain_whitelist: []`, `trusted_key_servers: []`, порт `8448` отсутствует, `/_matrix/federation/*` возвращает `404`.
- **Админ-API скрыт:** `/_synapse/admin/*` на уровне Caddy всегда возвращает `404`. Администрирование выполняется только локально через `docker compose exec`.
- **E2EE по умолчанию:** шифрование Megolm включается при создании комнаты до первого сообщения (`encryption_enabled_by_default_for_room_type: all`).
- **Приватные пуши:** `push.include_content: false` — текст сообщения никогда не уходит в push-службы Apple/Google/Mozilla; для доставки в Sygnal разрешена только внутренняя Docker-подсеть `172.30.0.0/24` (`ip_range_whitelist`).
- **Строгие HTTP-заголовки:** HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP с `script-src 'self' 'wasm-unsafe-eval'` (без `'unsafe-eval'`), `Cache-Control: no-cache` для `/sw.js` и `/index.html`.
- **Только 80/443 наружу:** порты PostgreSQL (`5432`), Synapse (`8008`) и Sygnal (`5000`) наружу не пробрасываются.

---

## Структура репозитория

```text
gaziva/
├─ .env.example                      # Шаблон переменных окружения (секреты, DOMAIN, VAPID)
├─ .gitignore                        # Исключения для секретов, ключей, данных БД и артефактов
├─ docker-compose.yml                # Стек: postgres, synapse, sygnal, caddy (подсеть 172.30.0.0/24)
├─ README.md                         # Эта документация
├─ infra/
│  ├─ RESTORE.md                     # Пошаговое восстановление сервера из бэкапа
│  ├─ caddy/
│  │  └─ Caddyfile                   # HTTPS, роутинг Matrix/SPA, CSP, блокировка admin/federation
│  ├─ synapse/
│  │  ├─ homeserver.yaml.template    # Шаблон конфигурации закрытого Synapse
│  │  └─ log.config                  # Логирование уровня WARNING
│  ├─ sygnal/
│  │  └─ sygnal.yaml.template        # Шаблон Web Push шлюза Sygnal (sygnal.yaml генерируется на сервере)
│  └─ scripts/
│     ├─ gen-vapid.sh                # Генерация VAPID-ключа (prime256v1) и вывод base64url
│     ├─ create-users.sh             # Интерактивное создание учётных записей (--no-admin)
│     ├─ create-room.sh              # Создание единственной E2EE-комнаты и авто-join
│     ├─ backup.sh                   # Ежедневный pg_dump + signing.key + конфиги (ротация 14 дн.)
│     └─ smoke.sh                    # Автопроверка живости, закрытости, CSP и E2EE в БД
└─ client/                           # Фронтенд-клиент (React 19, Vite, PWA, Rust Crypto)
```

---

## Локальная разработка клиента (Windows)

> В Windows PowerShell 5.1 скрипт `npm.ps1` может блокироваться политикой выполнения — используйте `npm.cmd` и `npx.cmd`.

```powershell
cd client
npm.cmd install
npm.cmd run dev            # dev-сервер (подключается к Synapse по HTTPS)
npm.cmd run typecheck      # проверка типов TypeScript (tsc --noEmit)
npm.cmd run lint           # проверка ESLint
npm.cmd run test           # unit-тесты (Vitest)
npm.cmd run build          # production-сборка в client/dist (включая .wasm и sw.js)
npx.cmd playwright test    # e2e-сценарии (два браузерных контекста)
```

---

## Порядок первичного деплоя на Linux-сервер

> [!IMPORTANT]
> Имя домена `DOMAIN` используется как `server_name` в Matrix. Изменить его после первого запуска без потери истории невозможно.

1. **Подготовка сервера:**
   - Настрой DNS A-запись для `DOMAIN` на IP сервера.
   - Открой в firewall только порты `22`, `80`, `443` (TCP/UDP).
   - Установи Docker и Docker Compose v2.

2. **Настройка переменных окружения:**
   ```bash
   cp .env.example .env
   chmod 600 .env
   # Заполни DOMAIN, ACME_EMAIL и сгенерируй случайные секреты (openssl rand -hex 32).
   # PARTNER_USER_ID оставь пустым для production (нужен только для локальной dev-отладки).
   ```

3. **Генерация VAPID-ключа для Web Push:**
   ```bash
   chmod +x infra/scripts/*.sh
   ./infra/scripts/gen-vapid.sh
   # Скопируй выведенный VAPID_PUBLIC_KEY в .env
   ```

4. **Генерация ключа подписи Synapse (`signing.key`) и конфигов:**
   ```bash
   set -a && source .env && set +a

   # Однократная генерация signing.key через образ Synapse (если ключа ещё нет)
   docker run --rm -v "$(pwd)/infra/synapse:/data" \
     -e SYNAPSE_SERVER_NAME="${DOMAIN}" \
     -e SYNAPSE_REPORT_STATS=no \
     ghcr.io/element-hq/synapse:v1.167.1 generate

   # Заменяем сгенерированный homeserver.yaml нашим жёстко ограниченным шаблоном
   envsubst < infra/synapse/homeserver.yaml.template > infra/synapse/homeserver.yaml
   envsubst < infra/sygnal/sygnal.yaml.template > infra/sygnal/sygnal.yaml
   ```

5. **Сборка клиента (`client/dist`) и запуск стека:**
   > Caddy раздаёт единый `client/dist` обоим пользователям (A и B), поэтому для production-сборки оставляй `VITE_PARTNER_USER_ID` пустым — клиент определяет собеседника автоматически из единственной комнаты. Переменная `VITE_PARTNER_USER_ID` опциональна и предназначена только для локальной dev-отладки.

   ```bash
   # Собери client/dist с переменными VITE_MATRIX_BASE_URL, VITE_MATRIX_SERVER_NAME
   # и VITE_VAPID_PUBLIC_KEY (из .env), оставив VITE_PARTNER_USER_ID пустым,
   # и размести результат в ./client/dist
   docker compose up -d
   docker compose ps
   ```

6. **Создание двух пользователей и приватной E2EE-комнаты:**
   ```bash
   ./infra/scripts/create-users.sh <логин_A>
   ./infra/scripts/create-users.sh <логин_B>
   ./infra/scripts/create-room.sh
   ```

7. **Проверка развёртывания (smoke-тест):**
   ```bash
   ./infra/scripts/smoke.sh
   ```

8. **Настройка автоматических бэкапов (cron):**
   ```cron
   30 3 * * * cd /path/to/gaziva && ./infra/scripts/backup.sh >> /var/log/gaziva-backup.log 2>&1
   ```
   Рекомендуется дополнительно копировать каталог `backups/` вне сервера (например, через `rclone` или `scp`).

---

## Справочник скриптов и документации

| Файл | Назначение |
|---|---|
| [`infra/scripts/gen-vapid.sh`](./infra/scripts/gen-vapid.sh) | Генерирует приватный VAPID-ключ (`prime256v1`, `chmod 600`) и выводит 65-байтный публичный ключ в `base64url` |
| [`infra/scripts/create-users.sh`](./infra/scripts/create-users.sh) | Создаёт обычного пользователя Synapse (`--no-admin`) с интерактивным вводом пароля |
| [`infra/scripts/create-room.sh`](./infra/scripts/create-room.sh) | Создаёт зашифрованную комнату (`m.megolm.v1.aes-sha2`), приглашает собеседника, принимает приглашение и завершает временные сессии |
| [`infra/scripts/backup.sh`](./infra/scripts/backup.sh) | Делает `pg_dump -Fc`, архивирует `*.signing.key`, `homeserver.yaml`, `sygnal.yaml`, `sygnal/secrets`, `.env`, удаляет копии старше 14 дней |
| [`infra/scripts/smoke.sh`](./infra/scripts/smoke.sh) | Проверяет контейнеры, коды `200`/`403`/`404`, заголовки CSP/`no-cache` и отсутствие открытого текста в `event_json` |
| [`infra/RESTORE.md`](./infra/RESTORE.md) | Пошаговое восстановление сервера с нуля из бэкапа (включая `*.signing.key` и проверку истории) |

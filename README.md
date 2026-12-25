# Gaziva

**Gaziva** — личный защищённый веб-мессенджер (PWA) поверх открытого протокола **Matrix**.
Интерфейс написан на React + TypeScript + `matrix-js-sdk` (Rust Crypto / WASM), серверная часть — изолированный стек Docker Compose: **Synapse + PostgreSQL 16 + Sygnal (Web Push) + Whisper STT (`faster-whisper`) + Caddy 2** (или системный nginx через `docker-compose.nginx.yml`).

## Ключевые меры безопасности

- **Закрытый сервер:** публичная регистрация (`enable_registration: false`), гостевой доступ, публичный каталог комнат, каталог пользователей и URL-превью полностью отключены.
- **Без федерации:** `federation_domain_whitelist: []`, `trusted_key_servers: []`, порт `8448` отсутствует, `/_matrix/federation/*` возвращает `404`.
- **Админ-API скрыт:** `/_synapse/admin/*` на уровне Caddy/nginx всегда возвращает `404`. Администрирование выполняется только локально через `docker compose exec`.
- **E2EE по умолчанию:** шифрование Megolm включается при создании комнаты до первого сообщения (`encryption_enabled_by_default_for_room_type: all`); фото, файлы и голосовые сообщения шифруются на клиенте (`EncryptedFile`, AES-CTR-256) до загрузки в Synapse (`max_upload_size: 50M`).
- **Локальная расшифровка голосовых (Whisper STT):** сервис `whisper` работает на CPU (`faster-whisper`, модель `base`, `int8`) без внешних API. Каждый запрос `POST /api/transcribe` валидируется через внутренний Synapse `/_matrix/client/v3/account/whoami` до чтения тела (никогда не fail-open), ограничен 20 МБ, пишет аудио в `/tmp` (`tmpfs`) с безусловным удалением в `finally` и никогда не логирует токены, имена файлов и текст расшифровки.
- **Приватные пуши:** `push.include_content: false` — текст сообщения никогда не уходит в push-службы Apple/Google/Mozilla; для доставки в Sygnal разрешена только внутренняя Docker-подсеть `172.30.0.0/24` (`ip_range_whitelist`).
- **Строгие HTTP-заголовки:** HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CSP с `script-src 'self' 'wasm-unsafe-eval'` (без `'unsafe-eval'`) и `media-src 'self' blob:`, `Cache-Control: no-cache` для `/sw.js` и `/index.html`.
- **Только 80/443 наружу:** порты PostgreSQL (`5432`), Synapse (`8008`), Whisper (`8009`) и Sygnal (`5000`) наружу не пробрасываются (в режиме системного nginx `8008` и `8009` привязаны строго к `127.0.0.1`).
- **Аудиозвонки 1:1 и демонстрация экрана:** кнопка трубки в шапке личного чата. Сигнализация — события Matrix `m.call.*` (включая `m.call.negotiate` для подключения экрана), зашифрованные Megolm как обычные сообщения; голос и видео идут напрямую по WebRTC (DTLS-SRTP), а если прямое соединение невозможно (NAT мобильных сетей) — через свой TURN-сервер coturn (сервер видит только зашифрованный SRTP). Публичные STUN/TURN (`turn.matrix.org`) не используются. TURN-учётки временные (1 ч), выдаются Synapse только авторизованным пользователям, релей во внутренние сети запрещён (`denied-peer-ip`). Настройки микрофона/динамика хранятся локально в браузере.
  - *Демонстрация экрана:* запускается кнопкой «Экран» во время активного звонка только с компьютера (передаётся только видео без системного звука, чтобы исключить эхо); просмотр чужого экрана работает и на десктопе, и на телефоне, включая полноэкранный режим и работу при свёрнутом в чат звонке.
  - *Ограничения и сеть:* домен `DOMAIN` должен указывать напрямую на сервер (проксирование через Cloudflare ломает `turn:${DOMAIN}:3478`); за облачным NAT нужно раскомментировать `external-ip` и `denied-peer-ip=<PUBLIC_IP>` в `infra/coturn/turnserver.conf`; в строгих корпоративных сетях, где закрыт порт 3478 (нет TURNS/443), звонок может не соединиться. На свежей вкладке без клика браузер может заблокировать звук рингтона (autoplay policy), а в свёрнутой PWA на iOS фоновые звонки не звенят — приходит только обезличенный Web Push.
- **Звонки по ссылке (Телемост):** авторизованные пользователи могут создавать ссылки-комнаты `https://<DOMAIN>/?meet=<code>` (до 8 участников, срок жизни по умолчанию бессрочный до ручного отзыва организатором или опционально 1–365 дней). Гости подключаются по ссылке без аккаунта Matrix (не раскрывается `created_by` организатора). Сигнализация WebRTC и временный чат (история до 50 сообщений) работают через WebSocket `/api/meet/{code}/ws` только в оперативной памяти: при отключении последнего участника чат мгновенно стирается, сообщения, токены, SDP и имена не пишутся в БД и логи. Временные TURN-учётки (24 ч) генерируются по `TURN_SHARED_SECRET` (HMAC-SHA1, формат coturn `use-auth-secret`) и обновляются через `POST /api/meet/{code}/ice`. CSP разрешает WebSocket только к своему домену (`connect-src 'self' wss://<DOMAIN>`).

---

## Структура репозитория

```text
gaziva/
├─ .env.example                      # Шаблон переменных окружения (секреты, DOMAIN, VAPID)
├─ .gitignore                        # Исключения для секретов, ключей, данных БД и артефактов
├─ docker-compose.yml                # Стек с Caddy: postgres, synapse, sygnal, whisper, caddy
├─ docker-compose.nginx.yml          # Стек под системный nginx: 127.0.0.1:8008 и 127.0.0.1:8009
├─ README.md                         # Эта документация
├─ infra/
│  ├─ RESTORE.md                     # Пошаговое восстановление сервера из бэкапа (БД, ключи, media_store)
│  ├─ caddy/
│  │  └─ Caddyfile                   # HTTPS, роутинг Matrix/Whisper/SPA, CSP, блокировка admin/federation
│  ├─ coturn/
│  │  └─ turnserver.conf.template    # TURN для аудиозвонков (use-auth-secret, запрет релея в приватные сети)
│  ├─ nginx/
│  │  └─ gaziva.conf.template        # Шаблон vhost для системного nginx (50m upload, /api/transcribe -> 8009)
│  ├─ whisper/
│  │  ├─ Dockerfile                  # Python 3.11-slim + ffmpeg, непривилегированный пользователь app (uid 1000)
│  │  ├─ requirements.txt            # FastAPI, uvicorn, python-multipart, httpx, faster-whisper
│  │  ├─ app.py                      # API: /api/transcribe, /api/invites, /api/register, /api/push-test, /api/meet
│  │  ├─ meet.py                     # Логика Gaziva Telemost (SQLite meet_rooms, TURN HMAC, RAM-хаб WebSocket)
│  │  ├─ test_app.py                 # Unit-тесты безопасности, инвайтов, push-test и временных файлов
│  │  └─ test_meet.py                # Unit-тесты Telemost (комнаты, ICE, слоты, WebSocket-хаб, очистка чата)
│  ├─ synapse/
│  │  ├─ homeserver.yaml.template    # Шаблон конфигурации закрытого Synapse (max_upload_size: 50M)
│  │  └─ log.config                  # Логирование уровня WARNING
│  ├─ sygnal/
│  │  └─ sygnal.yaml.template        # Шаблон Web Push шлюза Sygnal (sygnal.yaml генерируется на сервере)
│  └─ scripts/
│     ├─ gen-vapid.sh                # Генерация VAPID-ключа (prime256v1) и вывод base64url
│     ├─ create-users.sh             # Интерактивное создание учётных записей (--no-admin)
│     ├─ create-room.sh              # Создание E2EE-комнаты и авто-join
│     ├─ backup.sh                   # Ежедневный pg_dump + signing.key + конфиги + media_store (ротация 14 дн.)
│     └─ smoke.sh                    # Автопроверка живости, закрытости, /api/transcribe -> 401, CSP и E2EE в БД
└─ client/                           # Фронтенд-клиент (React 19, Vite, PWA, Rust Crypto)
```

---

## Локальная разработка и проверки (Windows)

> В Windows PowerShell 5.1 скрипт `npm.ps1` может блокироваться политикой выполнения — используйте `npm.cmd` и `npx.cmd`.

```powershell
# Клиент
cd client
npm.cmd install
npm.cmd run dev            # dev-сервер (подключается к Synapse по HTTPS)
npm.cmd run typecheck      # проверка типов TypeScript (tsc --noEmit)
npm.cmd run lint           # проверка ESLint
npm.cmd run test           # unit-тесты (Vitest)
npm.cmd run build          # production-сборка в client/dist (включая .wasm и sw.js)
npx.cmd playwright test    # e2e-сценарии (два браузерных контекста)

# Unit-тесты сервиса Whisper и Telemost (из корня репозитория)
python -X utf8 -m unittest discover -s infra/whisper -p "test_*.py" -v
```

---

## Порядок первичного деплоя на Linux-сервер

> [!IMPORTANT]
> Имя домена `DOMAIN` используется как `server_name` в Matrix. Изменить его после первого запуска без потери истории невозможно.

1. **Подготовка сервера:**
   - Настрой DNS A-запись для `DOMAIN` на IP сервера.
   - Открой в firewall порты `22`, `80`, `443` (TCP/UDP) и для звонков — `3478` (TCP/UDP) и `49160-49200` (UDP).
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

   # TURN для аудиозвонков (если у сервера приватный IP за NAT — раскомментируй external-ip в готовом файле)
   envsubst '${DOMAIN} ${TURN_SHARED_SECRET}' < infra/coturn/turnserver.conf.template > infra/coturn/turnserver.conf
   chmod 600 infra/coturn/turnserver.conf
   ```

5. **Сборка клиента (`client/dist`) и запуск стека:**
   > Для production-сборки оставляй `VITE_PARTNER_USER_ID` пустым.

   ```bash
   # Вариант A: встроенный Caddy (80/443 свободны)
   docker compose up -d --build
   docker compose ps

   # Вариант B: существующий системный nginx на хосте
   # Отрендери infra/nginx/gaziva.conf.template -> /etc/nginx/sites-available/gaziva.conf (через envsubst '${DOMAIN}')
   # и запусти:
   docker compose -f docker-compose.nginx.yml up -d --build
   ```

6. **Создание пользователей и приватной E2EE-комнаты:**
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
| [`infra/scripts/backup.sh`](./infra/scripts/backup.sh) | Делает `pg_dump -Fc`, архивирует `*.signing.key`, `homeserver.yaml`, `sygnal.yaml`, `sygnal/secrets`, `.env` и `media_store`, удаляет копии старше 14 дней |
| [`infra/scripts/smoke.sh`](./infra/scripts/smoke.sh) | Проверяет контейнеры, коды `200`/`403`/`404`, `POST /api/transcribe` → `401`, заголовки CSP/`no-cache` и отсутствие открытого текста в `event_json` |
| [`infra/RESTORE.md`](./infra/RESTORE.md) | Пошаговое восстановление сервера с нуля из бэкапа (включая `*.signing.key`, `media_store` и проверку истории) |

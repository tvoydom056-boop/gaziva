# Восстановление Gaziva из бэкапа

Инструкция предназначена для полного восстановления сервера **Gaziva** на чистом Linux-хосте (или в отдельном Docker Compose проекте для учебного прогона) из архивов, созданных скриптом [`infra/scripts/backup.sh`](./scripts/backup.sh).

> [!CAUTION]
> **Ключ подписи Synapse (`infra/synapse/<DOMAIN>.signing.key`) критически важен.**
> Без исходного `*.signing.key` восстановленный Synapse считается **другим** сервером: подписи событий и доверие клиентов нарушатся. Убедись, что файл `*.signing.key` присутствует в архиве `conf-YYYY-MM-DD.tgz` и совпадает с путём `signing_key_path` в `infra/synapse/homeserver.yaml`.

---

## Что потребуется

1. Чистый Linux-сервер с установленными `docker` и `docker compose` (v2).
2. Настроенная DNS A-запись домена `DOMAIN` на IP нового сервера и открытые порты `22`, `80`, `443` (TCP и UDP). Порты `5432`, `8008`, `8009`, `5000`, `8448` должны быть закрыты снаружи.
3. Файлы бэкапа за одну дату:
   - `backups/db-YYYY-MM-DD.dump` — бинарный дамп PostgreSQL (`pg_dump -Fc`);
   - `backups/conf-YYYY-MM-DD.tgz` — архив с `infra/synapse/*.signing.key`, `infra/synapse/homeserver.yaml`, `infra/sygnal/sygnal.yaml`, `infra/sygnal/secrets/vapid_private.pem`, `.env` (и `infra/synapse/log.config`);
   - `backups/api-YYYY-MM-DD.tgz` *(опционально, создаётся автоматически если `./data/api` не пуста)* — архив SQLite-базы инвайтов `./data/api/invites.db` (владелец в контейнере `whisper`: UID/GID `1000:1000`);
   - `backups/media-YYYY-MM-DD.tgz` *(опционально, создаётся автоматически если `infra/synapse/media_store` не пуста)* — архив медиа-хранилища Synapse с зашифрованными вложениями, голосовыми сообщениями и аватарами.
4. Ключ восстановления E2EE (Recovery Key) одного из пользователей — для финальной проверки расшифровки старой истории.

---

## Стратегия бэкапа `media_store`

В Gaziva v2 все фото, файлы и голосовые сообщения хранятся в `infra/synapse/media_store` в виде зашифрованных бинарных блобов (`application/octet-stream`, AES-CTR-256).

- Скрипт [`infra/scripts/backup.sh`](./scripts/backup.sh) по умолчанию (`BACKUP_MEDIA_STORE=1`) архивирует `infra/synapse/media_store` в `backups/media-YYYY-MM-DD.tgz` (если директория существует и не пуста) и ротирует архивы старше 14 дней вместе с дампами БД.
- Если объём `media_store` вырастет и ежедневная полная архивация станет тяжёлой, можно отключить архивацию в `backup.sh` через `BACKUP_MEDIA_STORE=0` и выгружать `infra/synapse/media_store` инкрементально через `rsync` / `rclone` на внешнее хранилище.
- Кэш модели Whisper (`data/whisper-cache/`) бэкапить не нужно — при запуске контейнера `whisper` веса модели скачиваются повторно автоматически.

---

## Шаг 1. Подготовка репозитория и распаковка конфигураций и медиа

```bash
git clone <url-репозитория> gaziva
cd gaziva
```

Скопируй архивы бэкапа в локальную папку `backups/` (например, через `scp`), затем распакуй ключи и конфиги в корень репозитория:

```bash
mkdir -p backups
chmod 700 backups
# (скопируй db-YYYY-MM-DD.dump, conf-YYYY-MM-DD.tgz и при наличии media-YYYY-MM-DD.tgz в ./backups/)

tar xzf backups/conf-YYYY-MM-DD.tgz
```

Если есть архив базы инвайтов (`backups/api-YYYY-MM-DD.tgz`), распакуй его в корень репозитория и выставь владельца `1000:1000` (пользователь `app` в контейнере `whisper`):

```bash
mkdir -p data/api
if [[ -f backups/api-YYYY-MM-DD.tgz ]]; then
  tar xzf backups/api-YYYY-MM-DD.tgz
fi
chown -R 1000:1000 data/api
```

Если есть архив медиа-хранилища (`backups/media-YYYY-MM-DD.tgz`), распакуй его в корень репозитория (архив содержит относительный путь `infra/synapse/media_store`):

```bash
if [[ -f backups/media-YYYY-MM-DD.tgz ]]; then
  tar xzf backups/media-YYYY-MM-DD.tgz
fi
```

Проверь, что все критичные файлы на месте и имеют корректные права доступа:

```bash
ls -la .env infra/synapse/*.signing.key infra/synapse/homeserver.yaml infra/sygnal/sygnal.yaml infra/sygnal/secrets/vapid_private.pem

chmod 600 .env infra/sygnal/secrets/vapid_private.pem
chmod 700 infra/sygnal/secrets

# TURN для аудиозвонков: конфиг не бэкапится (содержит секрет из .env) — рендерим заново
set -a && source .env && set +a
envsubst '${DOMAIN} ${TURN_SHARED_SECRET}' < infra/coturn/turnserver.conf.template > infra/coturn/turnserver.conf
chmod 600 infra/coturn/turnserver.conf
```

Убедись, что:
- `server_name` в `infra/synapse/homeserver.yaml` в точности совпадает с `DOMAIN` в `.env`;
- `signing_key_path` указывает на существующий файл `/data/<DOMAIN>.signing.key`;
- `infra/synapse/*.signing.key` и `infra/synapse/media_store` доступны пользователю контейнера Synapse (обычно UID `991`: `chown -R 991:991 infra/synapse/media_store`, если Synapse запускается не от root).

---

## Шаг 2. Поднятие PostgreSQL с правильной локалью

Запусти только сервис `postgres`, чтобы он инициализировал пустой кластер с параметрами `--encoding=UTF-8 --lc-collate=C --lc-ctype=C`:

```bash
docker compose up -d postgres
```

Дождись статуса `healthy`:

```bash
docker compose ps postgres
```

---

## Шаг 3. Восстановление базы данных (`pg_restore`)

Восстанови дамп в базу `synapse`:

```bash
docker compose exec -T postgres pg_restore \
  -U synapse \
  -d synapse \
  --clean \
  --if-exists \
  --no-owner \
  < backups/db-YYYY-MM-DD.dump
```

> Если `pg_restore` предупредит о несуществующих объектах при `--clean` на чистой БД — это нормально, проверь, что таблицы (например, `event_json`, `users`, `rooms`) действительно восстановились:

```bash
docker compose exec -T postgres psql -U synapse -d synapse -c "\dt" \
  -c "SELECT count(*) AS users FROM users; SELECT count(*) AS events FROM event_json;"
```

---

## Шаг 4. Сборка / размещение статики клиента и запуск стека

Если в репозитории ещё нет собранного фронтенда `client/dist/`, скопируй готовый `client/dist/` (собранный с тем же `VAPID_PUBLIC_KEY` из `.env`) или собери клиент.

Запусти весь стек (с пересборкой образа `whisper` при первом запуске):

```bash
docker compose up -d --build
docker compose ps
```

Убедись, что все сервисы (`postgres`, `synapse`, `sygnal`, `whisper`, `caddy` — или без `caddy` в режиме `docker-compose.nginx.yml`) находятся в состоянии `Up` / `healthy`, а в логах нет ошибок подписи или подключения к БД:

```bash
docker compose logs --tail=50 synapse sygnal whisper caddy
```

Выполни автоматическую smoke-проверку:

```bash
./infra/scripts/smoke.sh
```

Ожидаемый результат:
- `/_matrix/client/versions` → `200`;
- `/_matrix/client/v3/register` → `403`;
- `/_synapse/admin/v1/server_version` → `404`;
- `/_matrix/federation/v1/version` → `404`;
- `POST /api/transcribe` без токена → `401`;
- `POST /api/invites` и `GET /api/invites` без токена → `401`;
- `POST /api/register` с невалидным инвайтом → `400`/`404`;
- CSP содержит `'wasm-unsafe-eval'` и `media-src 'self' blob:` без `'unsafe-eval'`, на `/sw.js` и `/index.html` установлен `Cache-Control: no-cache`;
- в `event_json` нет открытого текста пробной фразы (`0`).

---

## Шаг 5. Проверка истории сообщений и медиа с ключом восстановления

1. Открой `https://<DOMAIN>/` в новом приватном окне браузера (или подключись через Element Web к `https://<DOMAIN>`).
2. Войди под одной из существующих учётных записей (новое устройство).
3. Введи свой **ключ восстановления (Recovery Key)** из 4S / Key Backup.
4. Убедись, что:
   - отображаются зашифрованные комнаты и «Избранное»;
   - старые текстовые сообщения, фото и голосовые сообщения (если восстанавливался `media_store`) расшифровываются и воспроизводятся без ошибок;
   - новые сообщения отправляются и доходят в обе стороны;
   - Web Push уведомления приходят на заблокированный телефон (при необходимости перевключи пуши в настройках).

---

## Шаг 6. Восстановление расписания бэкапов

Настрой ежедневный cron на новом сервере (пример — каждый день в 03:30):

```cron
30 3 * * * cd /path/to/gaziva && ./infra/scripts/backup.sh >> /var/log/gaziva-backup.log 2>&1
```

И не забудь снова настроить еженедельную выгрузку `backups/` на внешнее хранилище (`scp` / `rclone`), чтобы копия хранилась вне сервера.

# Восстановление Gaziva из бэкапа

Инструкция предназначена для полного восстановления сервера **Gaziva** на чистом Linux-хосте (или в отдельном Docker Compose проекте для учебного прогона) из архивов, созданных скриптом [`infra/scripts/backup.sh`](./scripts/backup.sh).

> [!CAUTION]
> **Ключ подписи Synapse (`infra/synapse/<DOMAIN>.signing.key`) критически важен.**
> Без исходного `*.signing.key` восстановленный Synapse считается **другим** сервером: подписи событий и доверие клиентов нарушатся. Убедись, что файл `*.signing.key` присутствует в архиве `conf-YYYY-MM-DD.tgz` и совпадает с путём `signing_key_path` в `infra/synapse/homeserver.yaml`.

---

## Что потребуется

1. Чистый Linux-сервер с установленными `docker` и `docker compose` (v2).
2. Настроенная DNS A-запись домена `DOMAIN` на IP нового сервера и открытые порты `22`, `80`, `443` (TCP и UDP). Порты `5432`, `8008`, `5000`, `8448` должны быть закрыты снаружи.
3. Два файла бэкапа за одну дату:
   - `backups/db-YYYY-MM-DD.dump` — бинарный дамп PostgreSQL (`pg_dump -Fc`);
   - `backups/conf-YYYY-MM-DD.tgz` — архив с `infra/synapse/*.signing.key`, `infra/synapse/homeserver.yaml`, `infra/sygnal/sygnal.yaml`, `infra/sygnal/secrets/vapid_private.pem`, `.env` (и `infra/synapse/log.config`).
4. Ключ восстановления E2EE (Recovery Key) одного из пользователей — для финальной проверки расшифровки старой истории.

---

## Шаг 1. Подготовка репозитория и распаковка конфигураций

```bash
git clone <url-репозитория> gaziva
cd gaziva
```

Скопируй архивы бэкапа в локальную папку `backups/` (например, через `scp`), затем распакуй ключи и конфиги в корень репозитория:

```bash
mkdir -p backups
chmod 700 backups
# (скопируй db-YYYY-MM-DD.dump и conf-YYYY-MM-DD.tgz в ./backups/)

tar xzf backups/conf-YYYY-MM-DD.tgz
```

Проверь, что все критичные файлы на месте и имеют корректные права доступа:

```bash
ls -la .env infra/synapse/*.signing.key infra/synapse/homeserver.yaml infra/sygnal/sygnal.yaml infra/sygnal/secrets/vapid_private.pem

chmod 600 .env infra/sygnal/secrets/vapid_private.pem
chmod 700 infra/sygnal/secrets
```

Убедись, что:
- `server_name` в `infra/synapse/homeserver.yaml` в точности совпадает с `DOMAIN` в `.env`;
- `signing_key_path` указывает на существующий файл `/data/<DOMAIN>.signing.key`;
- `infra/synapse/*.signing.key` доступен на чтение пользователю контейнера Synapse (обычно UID `991`, права `640` или `600` с владельцем `991:991`, если Synapse запускается не от root).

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

Запусти весь стек:

```bash
docker compose up -d
docker compose ps
```

Убедись, что все 4 сервиса (`postgres`, `synapse`, `sygnal`, `caddy`) находятся в состоянии `Up` / `healthy`, а в логах `synapse` нет ошибок подписи или подключения к БД:

```bash
docker compose logs --tail=50 synapse sygnal caddy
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
- CSP содержит `'wasm-unsafe-eval'` без `'unsafe-eval'`, на `/sw.js` и `/index.html` установлен `Cache-Control: no-cache`;
- в `event_json` нет открытого текста пробной фразы (`0`).

---

## Шаг 5. Проверка истории сообщений с ключом восстановления

1. Открой `https://<DOMAIN>/` в новом приватном окне браузера (или подключись через Element Web к `https://<DOMAIN>`).
2. Войди под одной из существующих учётных записей (новое устройство).
3. Введи свой **ключ восстановления (Recovery Key)** из 4S / Key Backup.
4. Убедись, что:
   - отображается приватная зашифрованная комната **Gaziva** с обоими участниками;
   - старые сообщения расшифровываются и читаются без заглушек «Не удалось расшифровать»;
   - новые сообщения отправляются и доходят в обе стороны;
   - Web Push уведомления приходят на заблокированный телефон (при необходимости перевключи пуши в настройках).

---

## Шаг 6. Восстановление расписания бэкапов

Настрой ежедневный cron на новом сервере (пример — каждый день в 03:30):

```cron
30 3 * * * cd /path/to/gaziva && ./infra/scripts/backup.sh >> /var/log/gaziva-backup.log 2>&1
```

И не забудь снова настроить еженедельную выгрузку `backups/` на внешнее хранилище (`scp` / `rclone`), чтобы копия хранилась вне сервера.

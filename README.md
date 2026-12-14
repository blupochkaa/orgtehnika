# Система учёта использования оргтехники

Учебный проект: веб-клиент, сервер и PostgreSQL запускаются из одного npm workspace-репозитория.

## Локальная разработка

1. Скопируйте `.env.example` в `.env` и задайте три разных пароля: bootstrap-пользователя PostgreSQL, `app_runtime` и `db_migrator`. Задайте также URL-кодированные варианты паролей для строк подключения. Не добавляйте `.env` в Git.
2. Запустите полный стек: `docker compose up --build`. Compose идемпотентно подготавливает роли и отдельную shadow-базу, применяет миграции от имени `db_migrator`, затем запускает API с `app_runtime`. Существующий volume PostgreSQL сохраняется; база и volume не удаляются и не пересоздаются.
3. Откройте веб-клиент по адресу `http://127.0.0.1:5173`.

Bootstrap-учётная запись `POSTGRES_USER` используется только для первоначальной настройки ролей и передачи владения существующими объектами. API получает только `DATABASE_URL` для `app_runtime`; Prisma CLI использует `MIGRATION_DATABASE_URL` для `db_migrator`. Роль миграций не является суперпользователем и не имеет `CREATEDB`; отдельная заранее созданная база `SHADOW_DATABASE_URL` используется только как Prisma shadow database. Prisma может очищать эту выделенную shadow-базу во время `migrate dev`, поэтому не направляйте эту переменную на базу с нужными данными.

Для разработки без контейнеров сначала выполните `npm install`, затем запустите PostgreSQL командой `docker compose up postgres db-bootstrap`. Используйте `npm run dev:web` и `npm run dev:api` в отдельных терминалах. `DATABASE_URL` должен указывать на `127.0.0.1` с пользователем `app_runtime`. Для применения миграций запускайте `npm run db:migrate:deploy --workspace @orgtehnika/api`; для разработки миграций — `npm run db:migrate:dev --workspace @orgtehnika/api`. Prisma CLI выберет `MIGRATION_DATABASE_URL`, а `migrate dev` использует `SHADOW_DATABASE_URL`.

## Доступ из локальной сети для тестирования

1. В `.env` укажите в `LAN_HOST` IP-адрес или имя этого компьютера, доступное с клиентских устройств.
2. Убедитесь, что порт из `LAN_HTTPS_PORT` разрешён локальным межсетевым экраном.
3. Запустите `docker compose --profile lan up --build`.
4. Откройте `https://<LAN_HOST>:8443` (если порт не меняли).

Caddy создаёт временный сертификат своей локальной CA. Чтобы браузеры на других компьютерах считали соединение доверенным, корневой сертификат этой CA потребуется отдельно установить в доверенные сертификаты каждого тестового устройства. Данные CA, включая приватный ключ, хранятся в Docker volume `caddy_data`, а не в репозитории.

После запуска LAN-профиля публичный корневой сертификат можно скопировать командой `docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt certs/caddy-root.crt`. Устанавливайте только этот публичный корневой сертификат; приватный ключ CA не экспортируйте.

Для замены временного сертификата сертификатом организации поместите выданную пару сертификат/ключ в локальную папку `certs/` и замените `tls internal` в `Caddyfile` на `tls /etc/caddy/certs/fullchain.pem /etc/caddy/certs/privkey.pem`. Папка `certs/` и файлы сертификатов исключены из Git.

PostgreSQL не публикуется в локальную сеть: доступ к приложению идёт через HTTPS-прокси Caddy. Для реального развёртывания нужно согласовать управление сертификатами, паролями и сетевым экраном организации.

## Структура

- `apps/web` — React, TypeScript и Vite.
- `apps/api` — NestJS и TypeScript.
- `packages/contracts` — общие типы обмена между клиентом и API.
- `docs/specifications` — согласованные спецификации функций.
- `tests/e2e` — конфигурация Playwright и будущие сквозные тесты.

Схема PostgreSQL хранится в `apps/api/prisma/schema.prisma`, а миграции — в `apps/api/prisma/migrations`.

В Docker-образах на Alpine устанавливается OpenSSL, необходимый Prisma для работы с системными криптографическими библиотеками.

## Проверки

- `npm run typecheck` — проверка типов.
- `npm test` — модульные тесты Vitest.
- `npm run test:e2e` — сквозные тесты Playwright.

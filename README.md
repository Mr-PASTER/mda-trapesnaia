# Трапезная МДА

Веб-приложение для управления трапезной: FastAPI-бэкенд, PostgreSQL и SPA-фронтенд,
упакованные в Docker Compose.

Наружу публикуется только фронтенд. API и база данных доступны исключительно во
внутренней сети compose (`frontend` → `api` → `db`), поэтому отдельные порты им не нужны.

## Локальный запуск

```bash
cd server
cp .env.example .env
docker compose up -d --build
```

- приложение — http://localhost:8080
- Swagger — http://localhost:8080/docs
- первый оператор: `docker compose exec api python -m app.create_operator --login <логин>`

---

# Развёртывание на сервере

Все команды выполняются **из каталога `server/`** — это корень Docker Compose.

## Этап 1. Подготовка сервера

1. Установить Docker Engine и плагин Compose — проверить: `docker compose version`.
2. В файрволе открыть только **80** и **443** (и SSH). Порты `8080` и `5432` наружу
   открывать не нужно: `8080` будет слушать только reverse-proxy, `5432` доступен
   лишь с самого сервера.
3. Получить код:

   ```bash
   git clone https://github.com/Mr-PASTER/mda-trapesnaia.git
   cd mda-trapesnaia/server
   ```

## Этап 2. Создать `.env` — что поменять

```bash
cp .env.example .env
nano .env
```

> Значения в `.env.example` — демонстрационные: обязательно замените секреты
> (`POSTGRES_PASSWORD`, `SEED_OPERATOR_PASSWORD`) на свои.

| Переменная | Что сделать |
|---|---|
| `POSTGRES_PASSWORD` | **Обязательно сменить.** Только URL-безопасные символы — пароль подставляется в строку подключения |
| `POSTGRES_USER`, `POSTGRES_DB` | Можно оставить `mda` |
| `SEED_OPERATOR_LOGIN`, `SEED_OPERATOR_PASSWORD` | **Задать** для первого оператора (пароль ≥ 8 символов). Оставить пустыми → создадите вручную на этапе 5 |
| `LDAP_ENABLED`, `LDAP_HOST`, `LDAP_BASE_DN`, `LDAP_BIND_DN`, `LDAP_BIND_PASSWORD` | Только если нужен вход через каталог — см. «LDAP-аутентификация» ниже |
| `LDAP_SYNC_ENABLED`, `LDAP_SYNC_FILTER` | `true` и фильтр импорта — чтобы ночью подтягивался список студентов |
| `FRONTEND_BIND` | `127.0.0.1` — если перед фронтом стоит reverse-proxy (этап 6) |
| `FRONTEND_PORT` | По умолчанию `8080`; менять не обязательно |
| `TZ`, `TIMEZONE` | Часовой пояс сервера — влияет на дедлайны и ночное обслуживание |
| `SESSION_TTL_DAYS` | Срок жизни сессии, по умолчанию `7` |
| `SESSION_COOKIE_SECURE` | `true` — **после** настройки HTTPS (этап 6) |
| `DOCS_ENABLED` | `false` — закрыть `/docs`, `/redoc`, `/openapi.json` в проде |

Файл `.env` в `.gitignore`, поэтому секреты в репозиторий не попадут. Меняя `.env`,
применяйте изменения командой `docker compose up -d`.

## Этап 3. Запустить

```bash
docker compose up -d --build
docker compose ps            # db, api, frontend — должны быть healthy
docker compose logs -f api   # миграции и seed справочных данных
```

При старте `api` сам применяет миграции и создаёт справочные данные — строку настроек
и типы питания («Мясо», «Пост», «Рыба»). Отдельные команды для этого не нужны.

## Этап 4. Проверить

```bash
curl -I http://127.0.0.1:8080/                                              # 200
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/api/v1/catalog/meal-types
# 401 — прокси до API работает, авторизация требуется
```

## Этап 5. Первый оператор

Если на этапе 2 вы задали `SEED_OPERATOR_LOGIN` и `SEED_OPERATOR_PASSWORD` — оператор
уже создан, входите с этими данными. Иначе создайте вручную:

```bash
docker compose exec api python -m app.create_operator --login root --full-name "Главный оператор"
```

Пароль запросится без эха. Открыть приложение: `http://<адрес-сервера>:8080`.

## Этап 6. HTTPS

1. Направить DNS-запись домена на сервер.
2. Поставить reverse-proxy с сертификатом. Пример для Caddy (сертификат получит сам):

   ```
   трапезная.example.org {
       reverse_proxy 127.0.0.1:8080
   }
   ```

3. В `.env` поменять и применить:

   ```
   FRONTEND_BIND=127.0.0.1
   SESSION_COOKIE_SECURE=true
   DOCS_ENABLED=false
   ```

   ```bash
   docker compose up -d
   ```

После этого фронт доступен только через HTTPS, cookie сессии идёт только по защищённому
соединению, а схема API закрыта.

## Этап 7. Бэкапы

Данные лежат в томе `mda_pgdata`. Ночной дамп по cron:

```bash
docker compose exec -T db pg_dump -U mda mda | gzip > /backup/mda-$(date +%F).sql.gz
```

Восстановление:

```bash
gunzip -c /backup/mda-2026-10-06.sql.gz | docker compose exec -T db psql -U mda -d mda
```

Копии стоит уносить с сервера (внешний диск или объектное хранилище).

## Этап 8. Обновление

На сервере из каталога `server/` того же клона, из которого запущен Compose:

```bash
sh ./docker/update.sh
```

Для Windows PowerShell:

```powershell
.\docker\update.ps1
```

Скрипт забирает опубликованные коммиты из удалённой ветки, которую отслеживает
текущая ветка. Он прекращает работу при локальных правках отслеживаемых файлов,
неопубликованных коммитах, расхождении веток или конфликте с локальным файлом,
например `server/.env`. При успешном обновлении Compose пересобирает образы,
заменяет изменившиеся контейнеры и ждёт запуска сервисов. Миграции применяются
при старте API. Локальный `server/.env` и том `mda_pgdata` сохраняются.

## LDAP-аутентификация (необязательно)

1. Заполнить `LDAP_*` в `server/.env`, оставить `LDAP_ENABLED=false`.
2. `docker compose up -d` — миграция добавит столбцы, поведение не меняется.
3. `docker compose exec api python -m app.integrations.ldap --service-only` —
   проверить, что каталог и сервисная учётка доступны.
4. Поставить `LDAP_ENABLED=true`, `docker compose up -d`, войти тестовым питающимся.
5. Задать `LDAP_SYNC_FILTER` и `LDAP_SYNC_ENABLED=true`, `docker compose up -d`.
   Первый прогон создаст весь список студентов.

Откат: `LDAP_ENABLED=false` и `docker compose up -d` — без пересборки БД.

Подробности и диагностика — `server/README.md`, раздел «LDAP-аутентификация».

## Ограничения

- **Один экземпляр `api`.** Миграции и обслуживание календаря выполняются при старте
  каждого процесса, а планировщик живёт внутри процесса uvicorn: не запускайте несколько
  реплик и не используйте `uvicorn --workers`.
- Пароль БД задаётся при первой инициализации тома. Его смена в `.env` на уже созданном
  томе ни на что не повлияет — нужен новый том или `ALTER USER` внутри контейнера.

## Диагностика

- `create_operator` падает с `UnicodeEncodeError: ... surrogates not allowed` → проблема
  кодировки консоли Windows, а не приложения: передайте ФИО и пароль аргументами
  (`--full-name "..." --password '...'`) или выполните `chcp 65001` перед командой.
- `api` не становится healthy → `docker compose logs api`. Чаще всего не поднялась `db`
  или неверный `DATABASE_URL`/`POSTGRES_PASSWORD`.
- Reverse-proxy отдаёт 502 → контейнер `api` не healthy (см. выше).
- После `docker compose down -v` данные БД теряются — `-v` удаляет том.
- Детали по локальной разработке, тестам и переменным — `server/README.md`.

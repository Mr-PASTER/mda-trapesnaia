# LDAP-авторизация

Самостоятельный Python-пакет для проверки логина и пароля живым `bind`'ом в
LDAP. Реализует контракт из
`docs/superpowers/specs/2026-10-12-ldap-auth-design.md` и подключается к
backend'у Трапезной МДА без изменения кода.

## Установка

```bash
cd ldap_module
uv sync
```

Пакет использует `ldap3` (чистый Python) и `pydantic-settings`.

## Настройка

Все параметры читаются из `.env` (и переменных окружения с префиксом `LDAP_`).
Скопируйте шаблон и заполните значения:

```bash
cp .env.example .env
```

Обязательные при `LDAP_ENABLED=true`: `LDAP_HOST`, `LDAP_BASE_DN`,
`LDAP_BIND_DN`, `LDAP_BIND_PASSWORD`. Полный список — в `.env.example`.

`LDAP_HOST` понимает `ldap://`, `ldaps://` и явный порт; без порта
используются 389 для `ldap` и 636 для `ldaps`. Режим TLS задаётся
`LDAP_TLS` (`none`, `starttls`, `ldaps`).

В `LDAP_LOGIN_FILTER` поддерживаются оба плейсхолдера: `{login}` и `%uid`
(стиль `ldap.conf`/FreeIPA). Логин подставляется экранированным по RFC 4515.

### Пример фильтра для FreeIPA / 389 DS

Можно оставить исходный фильтр одним значением — `%uid` подставится:

```dotenv
LDAP_LOGIN_FILTER=(&(&(|(objectclass=posixAccount))(|(memberof=cn=mdausers,cn=groups,dc=mpda,dc=mda)))(uid=%uid))
LDAP_USER_FILTER=
```

Или разделить: логин отдельно, ограничение по группе — в `LDAP_USER_FILTER`:

```dotenv
LDAP_LOGIN_FILTER=(uid=%uid)
LDAP_USER_FILTER=(&(|(objectclass=posixAccount))(|(memberof=cn=mdausers,cn=groups,dc=mpda,dc=mda)))
```

Оба варианта дают логически эквивалентный фильтр; второй удобнее, если
группа может меняться. Для FreeIPA пользователи
обычно лежат под `cn=users,cn=accounts,dc=...`, а не `cn=users,dc=...`.

### OpenLDAP (Debian 12)

- `LDAP_ID_ATTR=entryUUID` — правильный выбор; это операционный атрибут,
  клиент запрашивает его явно.
- Не используйте `sAMAccountName` в `LDAP_LOGIN_FILTER` — этого атрибута нет в
  стандартной схеме OpenLDAP. Достаточно `(uid=%uid)` или
  `(|(uid=%uid)(cn=%uid))`.
- Ограничение по группе через `memberof` работает только при включённом overlay
  `memberof`. Проверить без правки `.env`:
  ```bash
  uv run ldap-auth-check --login <логин> --login-filter '(uid=%uid)' \
    --user-filter '' --debug
  ```
  Если так пользователь находится, а с `memberof` — нет, причина в overlay или
  в DN группы.
- Если bind DN совпадает с `olcRootDN`, OpenLDAP проверяет `olcRootPW`, а не
  `userPassword` записи. На Debian 12 конфигурация лежит в `/etc/ldap/slapd.d`:
  ```bash
  sudo ldapsearch -Y EXTERNAL -H ldapi:/// -b cn=config \
    '(objectClass=olcDatabaseConfig)' dn olcRootDN olcRootPW
  ```
- StartTLS без настроенного TLS возвращает `protocolError` — используйте
  `LDAP_TLS=none`.
- `posixAccount` требует загруженной `nis.schema`; без неё фильтр по этому
  `objectClass` ничего не найдёт.

Вариант, повторяющий типовой рабочий конфиг OpenLDAP:

```dotenv
LDAP_BASE_DN=dc=mpda,dc=mda
LDAP_LOGIN_FILTER=(&(objectClass=person)(uid={login}))
LDAP_USER_FILTER=
LDAP_NAME_ATTR=cn
LDAP_ID_ATTR=entryUUID
```

### Пароль со спецсимволами в `.env`

Берите значение в **одинарные кавычки** — внутри них `#`, пробелы, `$`, `\` и
юникод сохраняются буквально:

```dotenv
LDAP_BIND_PASSWORD='p@ss#word with spaces $HOME \n end'
```

Правила `python-dotenv` (его использует `pydantic-settings`):

- **Одинарные кавычки** — литерал. Раскодируются только `\\` → `\` и `\'` → `'`;
  остальные последовательности вида `\n` остаются двумя символами.
- Если в пароле есть `'`, экранируйте его: `LDAP_BIND_PASSWORD='it\'s-secret'`.
  Одиночный `\` перед закрывающей кавычкой не сработает — пишите `\\`.
- **Двойные кавычки** используйте только при необходимости: `\n`, `\t`, `\b`,
  `\r` и т.п. там превращаются в управляющие символы; `"` и `\\` нужно
  экранировать. Пример: `LDAP_BIND_PASSWORD="p@ss\\"word"`.
- **Без кавычек** опасно: ` #` (пробел + решётка) начинает комментарий и
  обрезает пароль, а ведущие/хвостовые пробелы теряются. `#` без пробела перед
  ним остаётся частью значения.
- `${NAME}` и `${NAME:-default}` раскрываются **даже внутри одинарных кавычек**.
  Экранировать это в `.env` нельзя: `\${HOME}` даст обратный слэш плюс
  подставленное значение. Если пароль содержит `${`, задайте
  `LDAP_BIND_PASSWORD` **переменной окружения** (pydantic-settings читает её
  напрямую, без интерполяции) или используйте файл секретов.
- Наш код пароль не обрезает: пробелы внутри кавычек сохраняются.

CLI показывает длину пароля и предупреждает об управляющих символах — так видно
обрезку или лишнее экранирование, но сам пароль не раскрывается.

## Использование

```python
from ldap_auth import LdapAuthenticator, LdapUnavailable

authenticator = LdapAuthenticator()

try:
    identity = await authenticator.authenticate(login, password)
except LdapUnavailable:
    # каталог недоступен — 503 ldap_unavailable
    ...
else:
    if identity is None:
        # неверный логин/пароль, пустой пароль или найдено > 1 записи
        ...
    else:
        identity.uid        # стабильный ID из каталога
        identity.dn         # DN найденной записи
        identity.login      # логин в нижнем регистре
        identity.full_name  # ФИО из LDAP_NAME_ATTR
```

`LdapAuthenticator` можно собрать с явными настройками и своим коннектором:

```python
from ldap_auth import LdapAuthenticator, LdapSettings

settings = LdapSettings(_env_file=".env")
authenticator = LdapAuthenticator(settings=settings)
```

### Что происходит при вызове

1. `LDAP_ENABLED=false` → `None`, каталог не опрашивается.
2. Пустой логин или пустой/пробельный пароль → `None` без обращения к серверу.
3. Соединение (с учётом TLS) → bind сервисной учёткой.
4. Поиск под `LDAP_BASE_DN` фильтром
   `(&<LDAP_LOGIN_FILTER><LDAP_USER_FILTER>)`; логин экранируется по RFC 4515.
5. Ровно одна запись → новое соединение и bind найденным DN с введённым паролем.
6. Успех → `LdapIdentity`; неверный пароль → `None`; сетевая ошибка, таймаут,
   TLS или сбой сервисного bind → `LdapUnavailable`.

Все блокирующие вызовы `ldap3` выполняются в `asyncio.to_thread`, поэтому
`authenticate` безопасно вызывать из async-кода FastAPI. Соединения
короткоживущие: пул не используется (bind → search → rebind дешевле держать
локальными).

## Проверка рукопожатия

В пакет входит CLI, который проходит цепочку по этапам: транспорт (TCP/TLS) →
bind сервисной учёткой → поиск пользователя → bind его паролем. Пароль
запрашивается интерактивно и не логируется.

```bash
cd ldap_module

# только транспорт и сервисная учётка
uv run ldap-auth-check --service-only

# полная проверка: поиск и вход пользователя
uv run ldap-auth-check --login ivanov

# то же через модуль
uv run python -m ldap_auth --login ivanov
```

Полезные флаги: `--env-file PATH` (другой `.env`), `--timeout SECONDS`,
`--tls none|starttls|ldaps` (переопределить `LDAP_TLS` без правки `.env`),
`--bind-dn DN` / `--base-dn DN` / `--login-filter FILTER` /
`--user-filter FILTER` (проверить другие значения без правки `.env`),
`--no-user-bind` (остановиться после поиска), `--password` (не рекомендуется:
остаётся в истории команд), `--ask-bind-password` (интерактивно ввести пароль
сервисной учётки вместо значения из `.env`; CLI также сообщает, совпадает ли
введённое значение с загруженным — без вывода самих паролей), `--debug`
(подробная диагностика).

### Диагностика

При любом запуске CLI отдельно проверяет DNS и сырой TCP до каталога, поэтому
сразу видно, на каком уровне проблема:

- `DNS: не удалось разрешить ...` — имя хоста не резолвится (DNS/VPN).
- `TCP: host:port недоступен ...` — порт закрыт, не тот адрес или файрвол.
- `[FAIL] транспорт: ...` — TCP есть, но LDAP/TLS-соединение не поднялось;
  в сообщение подставляется `last_error` из `ldap3`.
- `[FAIL] сервисная учётка не прошла bind: result=invalidCredentials (49) — ...`
  — неверные `LDAP_BIND_DN` / `LDAP_BIND_PASSWORD`; в сообщении теперь есть код
  результата LDAP и подсказка (полный DN, TLS, запрет simple bind).
- `поиск в LDAP завершился ошибкой: noSuchObject` — неверный `LDAP_BASE_DN`
  (он должен быть внутри дерева, где существует bind-учётка).

Флаг `--debug` включает:

- версии Python и `ldap3`;
- сетевые логи `ldap3` (детализация `NETWORK`, чувствительные данные скрыты);
- traceback при ошибке транспорта или поиска.

В блоке конфигурации всегда видны:

- фактический путь к `.env` и найден ли он;
- длина пароля и **источник**: файл, переменная окружения или интерактивный
  ввод. Если окружение перекрывает `.env`, выводится предупреждение;
- предупреждение, если в пароле есть управляющие символы.

Если bind отвечает `invalidCredentials`, хотя пароль верный:

1. Запустите `--ask-bind-password`: CLI покажет, совпадает ли введённый пароль
   с загруженным из `.env`, и их длины. Совпадение снимает подозрение с разбора
   `.env`; несовпадение или разная длина указывает на кавычки/`${...}`/обрезку.
2. Проверьте `message=` в деталях bind — сервер иногда возвращает там причину
   (политика паролей, блокировка), хотя код остаётся `invalidCredentials (49)`.
3. Если DN существует (это можно проверить анонимным поиском), а пароль точно
   верный — проверьте политику учётной записи и необходимость TLS. Если сервер
   не поддерживает TLS, принудительно отключите его без правки `.env`:
   ```bash
   uv run ldap-auth-check --service-only --ask-bind-password --tls none --debug
   ```
4. Проверьте полный DN служебной учётки. В FreeIPA это обычно
   `uid=admin,cn=users,cn=accounts,dc=...`, в AD — `CN=...,CN=Users,DC=...`.
   Простой `cn=admin,dc=...` часто указывает на несуществующую запись.
5. Проверьте `LDAP_BASE_DN`: в FreeIPA пользователи лежат под
   `cn=users,cn=accounts,dc=...`, а не `cn=users,dc=...`.

Коды выхода:

| Код | Значение |
|---|---|
| `0` | все запрошенные этапы прошли |
| `2` | ошибка конфигурации или аргументов |
| `3` | транспорт/TLS недоступны |
| `4` | сервисная учётка не прошла bind |
| `5` | пользователь не найден или найдено > 1 записи |
| `6` | неверный пароль пользователя |

## Интеграция с backend'ом

Пакет не работает с БД. Upsert локальной записи (`users.auth_source`,
`users.ldap_uid`, `users.ldap_dn`) остаётся в `server/app/services`, как описано
в спеке:

```python
identity = await LdapAuthenticator().authenticate(login, password)
if identity is not None:
    user = await upsert_ldap_user(db, identity)
```

## Безопасность

- Пароли сервисной и пользовательской учёток не логируются и не сохраняются.
- Пустой пароль отклоняется до LDAP — это исключает «неаутентифицированный
  bind».
- Логин экранируется по RFC 4515, поэтому `*)(uid=*` не расширяет фильтр.
- `LDAP_TLS=none` допустим только во внутренней сети; для продакшена
  используйте `starttls` или `ldaps`.
- Сервисная учётка используется только для поиска; записи в каталог не
  выполняются.

## Тесты

```bash
uv run pytest -v
```

Реальный LDAP-сервер не нужен: `LdapAuthenticator` принимает любой объект с
методом `connect()`, поэтому в тестах используется фейковый коннектор.

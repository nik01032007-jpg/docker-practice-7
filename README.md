# Практическая работа № 7. Воспроизводимое окружение для веб-приложения

Веб-сервис хранит короткие заметки в Redis. HTTP-сервер написан на JavaScript с помощью встроенного модуля `node:http`. Библиотека `ioredis` выполняет запросы к базе.

За основу взят `03-compose` из учебного архива `docker-demo.zip`. В нём Go-приложение увеличивает счётчик в Redis. Я перенёс приложение на JavaScript и заменил счётчик на создание и чтение заметок. Для контейнеризации добавил установку зависимостей по `package-lock.json`, перенос файлов между стадиями сборки, проверку доступности API и настройку порта через `.env`. [Учебный архив](https://disk.yandex.ru/d/-3f0SMs1VOufkw/docker-demo.zip)

## Запуск

Нужны Git, запущенный Docker с Compose V2 и `curl` для запросов из терминала. При первой сборке Docker скачает базовые образы и npm-пакеты.

Из корня репозитория выполните команду запуска.

```bash
docker compose up -d --build --wait
```

API доступен на `http://127.0.0.1:8080`. Если порт 8080 занят, скопируйте `.env.example` в `.env` и поменяйте `APP_PORT`. Без `.env` Compose использует порт 8080. Node.js запускается внутри контейнера. Dockerfile и Compose фиксируют базовые образы по тегам и SHA-256.

| Запрос | Результат |
| --- | --- |
| `POST /notes` с JSON `{"text":"Моя заметка"}` | `201 Created`, JSON с идентификатором и текстом, заголовок `Location` |
| `GET /notes/{id}` | `200 OK` и JSON с заметкой или `404 Not Found` |
| `GET /healthz` | `200 OK` после успешного `PING` к Redis, при недоступности базы `503` |

## Как устроено окружение

- Стадия `prepare` копирует `package.json` и `package-lock.json`, устанавливает зависимости через `npm ci --omit=dev` и копирует `server.js`. Изменение кода затрагивает слой `COPY server.js`, а слой установки берётся из кэша. [Документация Docker о кэше](https://docs.docker.com/build/cache/optimize/)
- Стадия `runtime` получает через `COPY --from=prepare` только `server.js` и `node_modules`. Node.js доступен из базового образа. Сервер запускается от пользователя `node`. `.dockerignore` исключает из контекста `.git`, `.env`, локальный `node_modules` и временные файлы.
- Сервисы `app` и `redis` находятся в сети Compose. Compose передаёт приложению `REDIS_URL=redis://redis:6379`, где `redis` — имя сервиса. На компьютер опубликован только порт приложения, привязанный к `127.0.0.1`.
- Compose запускает приложение после успешного `redis-cli ping`. Само приложение становится готовым после успешного запроса к `/healthz`. Redis хранит строки в ключах `note:<uuid>`. Первый `POST` создаёт ключ через `SET`, поэтому пустой том готов к работе без отдельной миграции. Режим AOF записывает изменения в `/data`, который подключён к именованному тому `redis-data`. [Документация Docker о порядке запуска](https://docs.docker.com/compose/how-tos/startup-order/)

## Эксперименты

Эксперименты выполнены 9 декабря 2026 года в Linux ARM64 на Docker Engine 29.9.3 и Docker Compose v5.7.2. Имя проекта в приведённом выводе — `practice7-check`.

Команды выполняются последовательно в Bash или Zsh. В примерах используется порт 8080. Для проверки берётся новая копия репозитория и новое имя проекта Compose.

### 1. Запуск из чистой копии

```bash
git clone https://github.com/nik01032007-jpg/docker-practice-7.git docker-practice-7-check
cd docker-practice-7-check

export COMPOSE_PROJECT_NAME="practice7-check-$(date +%s)"
docker compose up -d --build --wait
docker compose ps

base=http://127.0.0.1:8080
headers=$(mktemp)
curl -sS -D "$headers" -w 'HTTP %{http_code}\n' \
  -H 'Content-Type: application/json' \
  --data '{"text":"Заметка для практики № 7"}' "$base/notes"
note_path=$(awk 'tolower($1)=="location:" {gsub(/\r/,"",$2); print $2}' "$headers")
printf '%s\n' "$note_path"
curl -sS -w 'HTTP %{http_code}\n' "$base$note_path"
```

Фрагмент вывода.

```text
Volume practice7-check_redis-data Created
Container practice7-check-redis-1 Healthy
Container practice7-check-app-1 Healthy
POST /notes → HTTP 201
{"id":"9b48fc53-7691-436e-b4d9-ac314e3ad591","text":"Заметка для практики № 7"}
GET /notes/{id} → HTTP 200
{"id":"9b48fc53-7691-436e-b4d9-ac314e3ad591","text":"Заметка для практики № 7"}
```

Новое имя проекта Compose даёт отдельный том. В ответе на создание сервер возвращает адрес заметки в заголовке `Location`. GET по этому адресу читает сохранённую запись.

### 2. Кэш сборки

```bash
docker compose --progress=plain build app
printf '\n// Проверка кэша сборки.\n' >> server.js
docker compose --progress=plain build app
git restore -- server.js
```

Фрагмент вывода.

```text
#9 [prepare 4/5] RUN npm ci --omit=dev
#9 CACHED
#10 [prepare 5/5] COPY server.js ./
#10 DONE 0.0s
#11 [runtime 3/4] COPY --from=prepare /app/node_modules ./node_modules
#11 CACHED
#12 [runtime 4/4] COPY --from=prepare /app/server.js ./server.js
#12 DONE 0.0s
```

Изменился только `server.js`. Docker повторил копирование исходного файла после установки зависимостей. Последняя команда возвращает исходник к версии из чистого клона.

### 3. Сохранение записи после пересоздания контейнеров

```bash
docker compose ps -q app
docker compose ps -q redis
docker compose down
docker volume inspect "${COMPOSE_PROJECT_NAME}_redis-data" --format '{{.Name}}'
docker compose up -d --build --wait
docker compose ps -q app
docker compose ps -q redis
curl -sS -w 'HTTP %{http_code}\n' "$base$note_path"
```

Фрагмент вывода.

```text
practice7-check_redis-data
app: f89971bf974d → 67f05df12089
redis: 783708153a7e → 0b4f34655f2c
GET /notes/{id} → HTTP 200
{"id":"9b48fc53-7691-436e-b4d9-ac314e3ad591","text":"Заметка для практики № 7"}
```

`docker compose down` удаляет контейнеры, сохраняя том `${COMPOSE_PROJECT_NAME}_redis-data`. Новые контейнеры Redis и приложения получают новые идентификаторы. Redis загружает записи из AOF в томе, и сервер возвращает ту же заметку.

### 4. Остановка и восстановление Redis

```bash
app_id=$(docker compose ps -q app)
app_started=$(docker inspect "$app_id" --format '{{.State.StartedAt}}')

docker compose stop redis
docker compose ps -a
curl -sS -w 'HTTP %{http_code}\n' "$base$note_path"
docker compose logs --tail=10 app redis

docker compose up -d --wait redis
curl -fsS --retry 10 --retry-delay 1 -w 'HTTP %{http_code}\n' "$base$note_path"
test "$(docker compose ps -q app)" = "$app_id" &&
  test "$(docker inspect "$app_id" --format '{{.State.StartedAt}}')" = "$app_started" &&
  printf 'Контейнер приложения продолжил работу\n'
```

Фрагмент вывода.

```text
Container practice7-check-redis-1 Stopped
GET /notes/{id} → HTTP 503
{"error":"Redis недоступен"}
app-1  | Redis GET: Stream isn't writeable and enableOfflineQueue options is false
Container practice7-check-redis-1 Healthy
GET /notes/{id} → HTTP 200
{"id":"9b48fc53-7691-436e-b4d9-ac314e3ad591","text":"Заметка для практики № 7"}
App container unchanged: 67f05df12089; StartedAt unchanged
```

При остановленной базе контейнер приложения продолжает работать, а запрос к заметке получает `503`. По логам видно, что операция `GET` в Redis завершилась ошибкой. После запуска базы `ioredis` восстанавливает соединение, и следующий успешный запрос возвращает сохранённую заметку.

После демонстрации остановите сервисы командой `docker compose down`. Данные останутся в именованном томе.

## План защиты на 5–7 минут

1. **1 минута.** Показать `compose.yaml` и запустить `docker compose up -d --build --wait`. Объяснить, как имя `redis` используется в `REDIS_URL` и как `healthcheck` отслеживает готовность.
2. **1 минута.** Отправить `POST /notes` и показать `201` и заголовок `Location`. Прочитать заметку через `GET`.
3. **1–2 минуты.** Выполнить `docker compose down`, снова запустить проект и повторить запрос по тому же адресу. Показать именованный том и объяснить роль AOF.
4. **2 минуты.** Открыть Dockerfile. Показать, что `package.json` и `package-lock.json` копируются до установки зависимостей, а исходник копируется после. Показать `CACHED` для `npm ci` в эксперименте и объяснить, что `COPY --from` переносит зависимости и код в итоговый образ.
5. **1 минута.** Остановить Redis, показать ответ `503` и ошибку операции `GET` в логах. Поднять Redis и повторить запрос.

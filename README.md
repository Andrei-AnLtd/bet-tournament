# Турнир на ставках

![Лидерборд: топ игроков и место игрока alice](docs/leaderboard.png)

*Демо-страница для наглядности: показывает ответ `GET /leaderboard` после запуска продюсера. В репозиторий она не входит, сам сервис отдаёт JSON.*

Сервис начисляет игрокам очки за выигранные ставки и показывает лидерборд. NestJS + PostgreSQL + RabbitMQ.

- 1 очко за каждый полный 1 USD выигрыша. Другие валюты пересчитываются по курсу из конфига.
- Отмена ставки (`bet.rollback`) снимает ровно те очки, которые за неё начислили.
- Повторы и любой порядок событий не портят счёт.

Почему сделано именно так, описано в [DECISIONS.md](DECISIONS.md).

## Запуск

Нужен только Docker.

```bash
docker compose up --build --wait
```

Сервис: http://localhost:3000/leaderboard. Управление RabbitMQ: http://localhost:15672, логин и пароль `tournament`.

### Проверка продюсером

```bash
docker compose run --rm producer
```

Продюсер отправляет в RabbitMQ около 1200 событий: обычные ставки, повторы, отмены (часть приходит раньше самой ставки) и ставку в неизвестной валюте. Затем он сам сравнивает очки каждого игрока с ожидаемыми и печатает `OK` или список расхождений. Часть ожидаемых ответов посчитана вручную для курса `EUR = 1.08`, поэтому после его изменения продюсер покажет ошибку.

Количество случайных ставок можно изменить:

```bash
docker compose run --rm producer node dist/producer/produce.js 10000
```

## API

### `GET /leaderboard`

Заголовок `X-Player-Id` необязательный.

```bash
curl -H "X-Player-Id: alice" http://localhost:3000/leaderboard
```

```json
{
  "top": [
    { "position": 1, "playerId": "bob", "points": 250 },
    { "position": 2, "playerId": "alice", "points": 108 }
  ],
  "player": { "position": 2, "playerId": "alice", "points": 108 }
}
```

- В `top` не больше 100 игроков. При равных очках выше тот, кто набрал их раньше.
- У игрока без очков `position` равен `null`. Без заголовка весь `player` равен `null`.
- `X-Player-Id` передаётся в UTF-8. Пустой или длиннее 128 символов: `400`.

### `GET /health`

Отвечает `200`, если сервис может обрабатывать ставки, и `503`, если недоступна база или RabbitMQ:

```json
{ "database": true, "rabbitmq": false }
```

## События

Exchange `bets` (topic). Тип события передаётся в routing key: `bet.settled` или `bet.rollback`.

```json
{
  "betId": "bet-1",
  "playerId": "alice",
  "currency": "EUR",
  "stake": "50.00",
  "winAmount": "100.00",
  "settledAt": "2026-01-15T12:00:00Z"
}
```

Для `bet.rollback` обязателен только `betId`.

События, которые не удалось обработать, лежат в очереди `tournament.bet-events.dead-letter`, причина записана в заголовке `x-error`.

### Как вернуть событие из очереди ошибок

Например, пришла ставка в новой валюте. Добавьте курс, пересоберите образ и включите в RabbitMQ перенос сообщений:

```bash
docker compose exec rabbitmq rabbitmq-plugins enable rabbitmq_shovel rabbitmq_shovel_management
```

Затем в [управлении RabbitMQ](http://localhost:15672) откройте очередь `tournament.bet-events.dead-letter`, раздел Move messages, и укажите очередь `tournament.bet-events`. Перенесутся все события сразу. Те, что по-прежнему с ошибкой, вернутся в очередь ошибок.

## Настройки

| Переменная | Что задаёт | По умолчанию |
|---|---|---|
| `PORT` | Порт HTTP | `3000` |
| `DATABASE_URL` | Подключение к PostgreSQL | обязательна |
| `RABBITMQ_URL` | Подключение к RabbitMQ | обязательна |
| `POINTS_BASIS` | За что давать очки: `win_amount` (вся выплата) или `net_win` (выплата минус ставка) | `win_amount` |

Курсы валют лежат в [config/currency-rates.json](config/currency-rates.json): сколько USD стоит одна единица валюты. С ошибкой в настройках или курсах сервис не запустится. После изменения курсов пересоберите образ: `docker compose up --build --wait`.

## Разработка

Нужны Node.js 22.22+ и Docker.

```bash
npm ci
cp .env.example .env
docker compose up -d --wait postgres rabbitmq
npm run start:dev
```

Продюсер без Docker: `npm run build`, затем `npm run produce`.

```bash
npm test            # быстрые тесты без базы и очереди
npm run test:e2e    # тесты на настоящих PostgreSQL и RabbitMQ, контейнеры поднимаются сами
npm run lint
npm run typecheck
```

## Как устроено

```
RabbitMQ -> BetsConsumer -> BetsService -> PostgreSQL (bets, player_scores)
                                                  |
             GET /leaderboard <- LeaderboardService
```

- [src/bets](src/bets): приём событий, расчёт очков, начисление и отмена.
- [src/leaderboard](src/leaderboard): топ-100 и место игрока.
- [src/config](src/config), [src/database](src/database): настройки, курсы, миграция.
- [src/producer](src/producer): продюсер для проверки.

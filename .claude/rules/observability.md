---
paths:
  - "src/health/**"
  - "src/shared/logger*.ts"
  - "src/healthcheck*.ts"
  - "src/main*.ts"
  - "src/app/oiParserApp*.ts"
---

# Наблюдение: журнал, минутная сводка, живость

Тема разделена на три файла:

| Файл | Что в нём |
|---|---|
| `.claude/rules/observability.md` | Журнал, минутная сводка, отметка живости |
| `.claude/rules/observability-alerts.md` | Тревоги, проблемы и восстановления, проверка отставания данных |
| `.claude/rules/observability-bot.md` | Ответы бота на команды: разметка, вёрстка, что показывает каждый ответ |

Тексты журнала и Telegram — на английском (решение владельца). Файлы: `src/health/*`, `src/shared/logger.ts`, `src/healthcheck.ts`.

## Журнал

Библиотека `pino`: одна строка — одна запись в виде JSON. В каждой строке поля `service` и `version` (`src/shared/logger.ts:11`); версия — настройка `APP_VERSION`, в образе она равна полному идентификатору изменения (`Dockerfile:25-27`, `.github/workflows/ci.yml:78-79`). Время — в виде даты ISO (`logger.ts:10`). Уровень — настройка `LOG_LEVEL`. Поля `databaseUrl` и `botToken` замазываются, в том числе вложенные на два уровня (`:12`). Ключ бота в тексте ошибок заменяется на `bot***` (`src/telegram/telegramErrorText.ts:1-9`), строка подключения к базе — на `postgres://***` (`src/health/healthMonitor.ts:45-51`, `src/shared/safeErrorText.ts:2-8`, `src/app/oiParserApp.ts:76-82`).

## Минутная сводка

Одна запись `minute summary` в минуту, содержимое — в поле `summary` (`src/health/healthMonitor.ts:180-194`, запись — `:189`). Срабатывает на границе минуты (допуск раннего срабатывания 1 с, `:38`, `:183`, `:252`); после выдачи все счётчики обнуляются (`src/health/minuteSummary.ts:128-152`, `:194`). Процентили — по ближайшему рангу (`src/health/percentile.ts:6-9`). Если данных нет, значение `null`. Наблюдатель запускается только после готовности базы и проверки адресов (`src/app/oiParserApp.ts:363`), поэтому сводок до этого момента нет.

| Поле | Смысл | Код |
|---|---|---|
| `request.count` | Все запросы к бирже за минуту, включая список монет и время | `minuteSummary.ts:54`, `:157` |
| `request.countByOutcome` | Число запросов по исходам: `ok`, `rateLimited`, `banned`, `forbidden`, `rejected`, `failed` | `:55`, `src/shared/oiParser.types.ts:1-8` |
| `request.countByAddress` | Число запросов по адресам | `minuteSummary.ts:56` |
| `request.maxUsedWeightByAddress` | Наибольший расход предела по заголовку биржи, по адресам | `minuteSummary.ts:59-64` |
| `request.duration.medianMs`, `p95Ms` | Длительность запроса | `minuteSummary.ts:57`, `:161` |
| `request.durationMaxMs` | Наибольшая длительность одного запроса за минуту: показывает отдельные зависшие запросы (до срока `REQUEST_TIMEOUT_MS`), которых медиана и 95-й процентиль не видят | `minuteSummary.ts:162` |
| `sample.newValueCount` | Замеры с новой отметкой биржи | `minuteSummary.ts:68-70` |
| `sample.unchangedCount` | Замеры с прежней отметкой (пропущены) | `minuteSummary.ts:70-72` |
| `sample.valueChangedWithSameTimeCount` | Значение другое, отметка та же (проверка гипотезы о значении и отметке) | `minuteSummary.ts:74-76` |
| `sample.klineChangeCount` | Состояний клайнов выдано в накопитель, включая заполненные | `minuteSummary.ts:78` |
| `sample.filledMinuteCount` | Минут, заполненных последним известным значением | `minuteSummary.ts:79` |
| `sample.maxPollGapMs`, `pollGapP99Ms` | Перерыв между опросами одной монеты: наибольший и 99-й процентиль | `minuteSummary.ts:81-83`, `:170-171` |
| `sample.valueAge.medianMs`, `p95Ms` | Возраст значения: момент получения минус отметка биржи | `minuteSummary.ts:85-87`, `src/aggregation/minuteKlineAggregator.ts:49` |
| `sample.minuteLateness.medianMs`, `p95Ms` | Через сколько после конца минуты замера пришло значение этой минуты (только когда позже конца) | `minuteSummary.ts:89-91`, `minuteKlineAggregator.ts:34-38` |
| `sample.newMinuteValueAge.medianMs`, `p95Ms` | Возраст значения новой минуты: для каждой монеты, у которой в эту минуту принят первый замер новой минуты (его минута по отметке биржи отличается от минуты текущего клайна), момент получения минус отметка биржи этого замера. Показывает, насколько свежим было значение, когда мы его получили: наш опрос плюс задержка публикации на бирже; редкие обновления тихих монет на бирже сюда не входят, потому что считается только момент нашего приёма относительно отметки биржи. Первый замер монеты после запуска не считается | `minuteSummary.ts:93-95`, `:174`, `minuteKlineAggregator.ts:51` |
| `sample.newMinuteValueCoinCount` | Сколько монет получили значение новой минуты в эту минуту; рядом `context.symbolCount` даёт долю. Монета без нового значения в счёт не входит | `minuteSummary.ts:175` |
| `sweep.completedCount` | Обходов (режим `sweep`) этого процесса за минуту, прошедших до конца | `minuteSummary.ts:98-107`, `:178`, `src/health/healthMonitor.ts:310-312`, `src/polling/addressWorker.ts` |
| `sweep.skippedByPauseCount` | Обходов, пропущенных из-за паузы адреса (в том числе прерванных паузой) | `minuteSummary.ts:104-105`, `:179` |
| `sweep.carriedOverCount` | Сумма за минуту: сколько монет ещё ждали отправки в очереди адреса в момент его следующего обхода (перенос вместо пропуска, `.claude/rules/exchange-limits.md`); ноль — каждый обход начинался с пустой очереди | `minuteSummary.ts:109-111`, `:180`, `src/polling/addressWorker.ts` |
| `sweep.sweepDuration.maxMs`, `p95Ms` | Длительность обхода: от его начала до момента, когда очередь адреса опустела и пришли ответы на отправленные запросы. Считается по обходам, законченным в эту минуту | `minuteSummary.ts:113-115`, `:181`, `src/polling/addressWorker.ts` |
| `write.count`, `write.failureCount` | Успешных записей и сбоев за минуту | `minuteSummary.ts:117-118`, `:124-126` |
| `write.upsertRowCount`, `write.updateOnlyRowCount` | Строки, затронутые вставкой и обновлением | `minuteSummary.ts:119-120` |
| `write.durationMaxMs`, `durationP95Ms` | Время записи пачки | `minuteSummary.ts:121`, `:188-189` |
| `context.symbolCount` | Монет в очереди (за вычетом исключённых) | `src/app/oiParserApp.ts:353`, `src/polling/symbolQueue.ts:99-101` |
| `context.pendingRowCount` | Состояний клайнов в накопителе на момент выдачи | `oiParserApp.ts:354` |
| `context.activeAddressCount`, `pausedAddressList` | Адреса, которым можно слать, и адреса на паузе по текущему состоянию защиты; в список паузы входят и адреса, которых нет на интерфейсах | `:348-361` |

Читать сводку: `docker compose logs --no-log-prefix app | jq -c 'select(.msg == "minute summary")'` (`docs/deploy.md`, раздел 6).

Прочие записи журнала: `Starting oi-parser-binance` (поля `appVersion`, `pollMode`, `addressCount`, `weightBudgetPerAddress`; в режиме `sweep` ещё `denseWindow {startMs, endMs, sharePercent}` и `endGuardMs`; список монет в этот момент ещё не загружен, поэтому числа обходов нет; `src/main.ts:89-106`), `Sweep schedule` (только режим `sweep`, один раз после первой загрузки списка монет, `src/app/oiParserApp.ts:591-593`; поля `pollMode`, `addressCount` — адреса, найденные на интерфейсах, `symbolCount`, `weightBudgetPerAddress`, `sweepsPerAddress`, `denseWindow`, `endGuardMs`, `sweepMomentList` — моменты обходов минуты строками вида `1.6A`, `unavailableDetail`; `src/polling/pollPlan.types.ts:20-30`), `started` (после запуска; в записи те же поля плана опроса в `pollPlan`; `healthMonitor.ts:494`), `address paused` (уровень warn, `:347`) и `address resumed` (info, `:341`), `Symbol list refreshed` (info, `src/app/exchangeHousekeeping.ts:60-67`), `Open interest request rejected …` (warn; три варианта текста, ниже), `database write failed` (error, `healthMonitor.ts:299`), `Database is not ready, waiting` (warn, не чаще раза в минуту, иначе debug с текстом `Database is still not ready, waiting`; `oiParserApp.ts:172-191`), `database not ready at start` (warn не чаще раза в минуту, иначе debug; `healthMonitor.ts:406-411`), `address pause save failed` (error, не чаще раза в минуту на адрес, иначе debug; `:433-438`), `fatal error` (fatal, `:489`), `alert` (warn — только тревога, прошедшая подавление повтора; у тревог с признаком `isRoutine`, в том числе у восстановления, уровень info, `src/telegram/alertSender.ts:323-325`), `alert delivered after retry` (info, `:228`), `Alert delivery failed` (error; `:207-210`, `:268`), `Alert delivery handler failed` (error, исключение в обратном вызове доставки; `:117-121`), `data lag check skipped: the latest rows could not be read` (warn, `src/health/dataLagMonitor.ts:81`), `data lag check failed` (error, `:112-114`), `Old klines deleted` (info, один раз за проход очистки старых строк; поля `deletedRowCount` — сколько строк удалено, `symbolCount` — сколько монет обойдено, `cutoffTime` — граница срока хранения (строки старше неё удалены), `durationMs` — длительность прохода; `src/database/klineRetentionCleaner.ts:63-71`), `Old kline cleanup failed, the next pass will retry` (warn, сбой прохода очистки; поля `errorText` — текст ошибки без строки подключения, `deletedRowCount` — сколько строк успели удалить до сбоя; отдельной тревоги в Telegram нет; `:77-80`) и `Old kline cleanup pass crashed` (error, исключение, вышедшее за пределы прохода; поле `errorText`; `:97-99`). Очистка работает раз в час, первый проход через 5 минут после запуска, поэтому первая запись `Old klines deleted` появляется примерно через 6–10 минут после запуска (раздел «Очистка старых строк» в `.claude/rules/database.md`).

Записи о сбоях внутри самого приложения и о расписании обходов (поле `err` или `errorText` несёт текст ошибки):

- `Open interest request rejected, symbol excluded until the next symbol list refresh` (warn): отказ с кодом −1121 по монете (`src/polling/addressWorker.ts:59-62`). `Open interest request rejected with an unexpected code, a sweep retries it once` (warn): другой отказ 4xx в режиме `sweep` (`:68-71`, вызов без права повтора — `:239`). `Open interest request rejected with an unexpected code, symbol queued for a retry` (warn): другой отказ 4xx в режиме `round` (`:77-80`, вызов с правом повтора — `:155`).
- `Open interest sample handler failed` (error, поля `err`, `symbol`): исключение в обработчике замера (`addressWorker.ts:97`).
- `Open interest request handling failed` (error, поля `err`, `symbol`): исключение при обработке запроса (`addressWorker.ts:161`, `:395`).
- `Open interest sweep failed` (error, поле `err`): исключение в продолжении после запроса обхода (`addressWorker.ts:415`).
- `Sweep schedule is unavailable, falling back to round polling` (warn, поле `detail`): работник перешёл на режим `round` (`addressWorker.ts:514`). `Sweep schedule is available again, sweep polling resumed` (info): работник вернулся к обходам (`:527`).
- `sweep schedule unavailable, round polling is used` (warn, поле `detail`) и `sweep schedule available again, sweep polling resumed` (info): те же события в записи наблюдателя, строчными буквами в начале (`src/health/healthMonitor.ts:323`, `:335`). Работник и наблюдатель пишут по записи каждый, поэтому на одно событие приходится две записи.
- `Server clock moved backwards, the sweep schedule restarts from the current time` (warn, поле `backwardMs`): часы ушли назад больше чем на 1 с, следующий обход ищется от текущего времени (`addressWorker.ts:13`, `:556-562`). `Sweep start was missed by more than the allowed delay` (warn, поле `lateMs`): обход опоздал больше чем на 5 с и отброшен (`:12`, `:568`).
- `minute summary failed` (error): сбой при построении или выдаче сводки; следующая сводка назначена до этого (`healthMonitor.ts:183`, `:191-193`).
- `heartbeat write failed` (error): отметку живости записать не удалось (`healthMonitor.ts:196-200`).
- `clock drift measurement skipped, the time request was too slow` (info, поля `driftMs`, `uncertaintyMs`): расхождение часов больше 250 мс, но не больше погрешности измерения (половины длительности запроса времени); ни тревоги, ни нормы это измерение не даёт (`healthMonitor.ts:377-381`, правило — `.claude/rules/observability-alerts.md`).
- `exchange silence check failed` (error, `healthMonitor.ts:208`) и `disk space check failed` (error, `:238`, `:241`): исключение в проверке молчания биржи или места на диске.
- `Telegram reply failed` (warn): ответ в чат не отправился (`src/bot/commandBot.ts:115`). `Telegram command failed` (error, поля `report`, `errorText`): ответ на команду не построился, в чат уходит `⚠️ Failed: <ошибка>` (`:125`, `:127`). `Telegram message edit failed` (warn, поле `errorText`): правка отчёта кнопкой `🔄 Refresh` не удалась по причине, кроме «сообщение не изменилось»; отчёт уходит новым сообщением (`:152-153`). `Telegram message is already up to date` (debug, поле `report`): Telegram ответил, что сообщение не изменилось (`:146-148`). `Telegram callback answer failed` (warn): ответ на нажатие кнопки не отправился (`:181-183`). `bot database query failed` (error): чтение базы для ответа бота не удалось (`src/bot/botReports.ts:52`).
- `Shutdown step failed` (error, поля `step`, `errorText`): шаг остановки упал, остальные шаги всё равно выполняются (`src/app/oiParserApp.ts:735-737`, `src/app/shutdownSteps.ts:3-11`).

## Отметка живости

- Файл по пути из `HEARTBEAT_FILE_PATH` (по умолчанию `/tmp/oi-parser-heartbeat`, `src/shared/defaults.ts:1`); содержимое — время записи в миллисекундах (`src/health/heartbeat.ts:6-19`).
- Первая запись — сразу при запуске наблюдателя (`healthMonitor.ts:245-256`, запись — `:254`), дальше каждые 5 с (`:35`, `:202-212`). Но наблюдатель запускается не в начале запуска, а при сборке частей — после готовности базы и проверки адресов (`src/app/oiParserApp.ts:230`, `:363`, `:530`). Пока база не готова или нет ни одного годного адреса, отметки нет и проверка живости Docker падает; для выкладки это значит «приложение не поднялось», так и задумано (`docs/deploy.md`, раздел 4).
- Проверка живости — отдельная программа: файл отсутствует, нечитаем или старше 30 с — код 1 (`src/healthcheck.ts:4`, `:16-33`). Docker вызывает её каждые 10 с (срок 5 с, начальный период 60 с, три неудачи) (`Dockerfile:33`).
- Файл временный `…tmp` записывается и переименовывается; в имени временного файла номер процесса и счётчик записей, поэтому параллельные записи не пересекаются (`heartbeat.ts:6-19`).

## Что приёмка берёт из сводки

См. `docs/plan.md`, раздел 9 (таблица «откуда снимается»).

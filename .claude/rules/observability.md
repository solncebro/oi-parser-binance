# Наблюдение: журнал, минутная сводка, тревоги, живость

Тексты журнала и Telegram — на английском (решение владельца). Файлы: `src/health/*`, `src/telegram/alertSender.ts`, `src/shared/logger.ts`, `src/healthcheck.ts`.

## Журнал

Библиотека `pino`: одна строка — одна запись в виде JSON. В каждой строке поля `service` и `version` (`src/shared/logger.ts:11`); версия — настройка `APP_VERSION`, в образе она равна полному идентификатору изменения (`Dockerfile:25-27`, `.github/workflows/ci.yml:78-79`). Время — в виде даты ISO (`logger.ts:10`). Уровень — настройка `LOG_LEVEL`. Поля `databaseUrl` и `botToken` замазываются, в том числе вложенные на два уровня (`:12`). Ключ бота в тексте ошибок заменяется на `bot***` (`src/telegram/alertSender.ts:25-29`), строка подключения к базе — на `postgres://***` (`src/health/healthMonitor.ts:19-25`, `src/app/oiParserApp.ts:59-65`).

## Минутная сводка

Одна запись `minute summary` в минуту, содержимое — в поле `summary` (`healthMonitor.ts:110-123`). Срабатывает на границе минуты (допуск раннего срабатывания 1 с, `:18`, `:113`, `:172`); после выдачи все счётчики обнуляются (`src/health/minuteSummary.ts:98-117`, `:150`). Процентили — по ближайшему рангу (`src/health/percentile.ts:6-9`). Если данных нет, значение `null`. Наблюдатель запускается только после готовности базы и проверки адресов (`src/app/oiParserApp.ts:309`), поэтому сводок до этого момента нет.

| Поле | Смысл | Код |
|---|---|---|
| `request.count` | Все запросы к бирже за минуту, включая список монет и время | `minuteSummary.ts:46-58` |
| `request.countByOutcome` | Число запросов по исходам: `ok`, `rateLimited`, `banned`, `forbidden`, `rejected`, `failed` | `:48`, `src/shared/oiParser.types.ts:1-8` |
| `request.countByAddress` | Число запросов по адресам | `minuteSummary.ts:49` |
| `request.maxUsedWeightByAddress` | Наибольший расход предела по заголовку биржи, по адресам | `minuteSummary.ts:52-57` |
| `request.duration.medianMs`, `p95Ms` | Длительность запроса | `minuteSummary.ts:126` |
| `sample.newValueCount` | Замеры с новой отметкой биржи | `minuteSummary.ts:60-65` |
| `sample.unchangedCount` | Замеры с прежней отметкой (пропущены) | `minuteSummary.ts:63-65` |
| `sample.valueChangedWithSameTimeCount` | Значение другое, отметка та же (проверка гипотезы о значении и отметке) | `minuteSummary.ts:67-69` |
| `sample.klineChangeCount` | Состояний клайнов выдано в накопитель, включая заполненные | `minuteSummary.ts:71` |
| `sample.filledMinuteCount` | Минут, заполненных последним известным значением | `minuteSummary.ts:72` |
| `sample.maxPollGapMs`, `pollGapP99Ms` | Перерыв между опросами одной монеты: наибольший и 99-й процентиль | `minuteSummary.ts:134-135` |
| `sample.valueAge.medianMs`, `p95Ms` | Возраст значения: момент получения минус отметка биржи | `minuteSummary.ts:78-80`, `src/aggregation/minuteKlineAggregator.ts:49` |
| `sample.minuteLateness.medianMs`, `p95Ms` | Через сколько после конца минуты замера пришло значение этой минуты (только когда позже конца) | `minuteSummary.ts:82-84`, `minuteKlineAggregator.ts:34-38` |
| `write.count`, `write.failureCount` | Успешных записей и сбоев за минуту | `minuteSummary.ts:94-96`, `:140-141` |
| `write.upsertRowCount`, `write.updateOnlyRowCount` | Строки, затронутые вставкой и обновлением | `minuteSummary.ts:87-92` |
| `write.durationMaxMs`, `durationP95Ms` | Время записи пачки | `minuteSummary.ts:144-145` |
| `context.symbolCount` | Монет в очереди (за вычетом исключённых) | `src/app/oiParserApp.ts:299`, `src/polling/symbolQueue.ts:99-101` |
| `context.pendingRowCount` | Состояний клайнов в накопителе на момент выдачи | `oiParserApp.ts:300` |
| `context.activeAddressCount`, `pausedAddressList` | Адреса, которым можно слать, и адреса на паузе, по текущему состоянию защиты | `:294-307` |

Читать сводку: `docker compose logs --no-log-prefix app | jq -c 'select(.msg == "minute summary")'` (`docs/deploy.md`, раздел 6).

Прочие записи журнала: `Starting oi-parser-binance`, `started` (после запуска), `address paused` (уровень warn) и `address resumed`, `Symbol list refreshed`, `Open interest request rejected …` (warn), `database write failed` (error), `Database is not ready, waiting` (warn, не чаще раза в минуту, иначе debug; `oiParserApp.ts:148-167`), `database not ready at start` (`healthMonitor.ts:250-263`), `address pause save failed` (error, не чаще раза в минуту на адрес, иначе debug; `:265-283`), `fatal error` (`:285-290`), `alert` (warn — только тревога, прошедшая подавление повтора, `src/telegram/alertSender.ts:290`), `alert delivered after retry` (`:216`), `Alert delivery failed` (error; `:196-199`, `:250`).

## Отметка живости

- Файл по пути из `HEARTBEAT_FILE_PATH` (по умолчанию `/tmp/oi-parser-heartbeat`, `src/shared/defaults.ts:1`); содержимое — время записи в миллисекундах (`src/health/heartbeat.ts:6-19`).
- Первая запись — сразу при запуске наблюдателя (`healthMonitor.ts:165-176`, запись — `:174`), дальше каждые 5 с (`:15`, `:131-141`). Но наблюдатель запускается не в начале запуска, а при сборке частей — после готовности базы и проверки адресов (`src/app/oiParserApp.ts:309`, `:412-443`). Пока база не готова или нет ни одного годного адреса, отметки нет и проверка живости Docker падает; для выкладки это значит «приложение не поднялось», так и задумано (`docs/deploy.md`, раздел 4).
- Проверка живости — отдельная программа: файл отсутствует, нечитаем или старше 30 с — код 1 (`src/healthcheck.ts:4`, `:16-33`). Docker вызывает её каждые 10 с (срок 5 с, начальный период 60 с, три неудачи) (`Dockerfile:33`).
- Файл временный `…tmp` записывается и переименовывается; в имени временного файла номер процесса и счётчик записей, поэтому параллельные записи не пересекаются (`heartbeat.ts:6-19`).

## Тревоги

Отправка: `createAlertSender` (`src/telegram/alertSender.ts:96-310`). Каждое сообщение начинается с `[oi-parser-binance] ` (`:15`, `:48`).

| Ключ | Когда | Текст | Базовый промежуток |
|---|---|---|---|
| `started` | Запуск закончен (`healthMonitor.ts:292-295`) | `Started: version <версия>, addresses <адреса>, symbols <число>` и при отсутствующих адресах `, missing addresses <адреса>` (`:27-35`) | каждый запуск |
| `fatal-no-address` | Ни одного адреса из списка нет на интерфейсах; одна тревога на событие (`src/app/oiParserApp.ts:377-380`, `:423-433`) | `No source address from SOURCE_ADDRESS_LIST is present on the network interfaces: <список>` | каждый раз |
| `fatal-error` | Необработанное исключение или отказ обещания; уходит перед остановкой (`healthMonitor.ts:285-290`, `src/main.ts:62-86`) | `Fatal error: <текст ошибки без пароля>` | каждый раз |
| `database-not-ready` | База не готова при запуске дольше 30 с (`oiParserApp.ts:164-166`, `healthMonitor.ts:250-263`) | `Database is not ready at start: <текст ошибки>. Waiting` | 1 час |
| `exchange-silent` | Нет успешных ответов биржи дольше 30 с; проверка каждые 5 с (`healthMonitor.ts:12`, `:86-96`, `:131-141`) | `No successful exchange responses for <N> s` | 60 с |
| `observation-gap` | 99-й процентиль перерыва между опросами за минуту выше `OBSERVATION_GAP_LIMIT_MS`; проверка на каждой сводке (`:98-108`, `:119`) | `Polling gap (99th percentile <N> s) exceeds the observation limit <N> s: kline rows are not created for affected symbols` | 10 минут (`:9`) |
| `address:<адрес>:<причина>` | Адрес на паузе или отсутствует (`:37-61`, `:221-230`); для выключенного — ключ `address:<адрес>:banned:disabled` | `Address <адрес> paused: <причина> until <время>. <подробности>`; для выключенного — `… is banned by the exchange and disabled until restart`; для отсутствующего — `… is not present on the network interfaces and is skipped`; для восстановленной после перезапуска — в подробностях `restored after restart` | 60 с |
| `address:<адрес>:pause-extended` | Биржа назвала срок блокировки на больше чем минуту позже прежней сообщённой границы, пока прежняя граница ещё не наступила (`src/app/pausePersistence.ts:11`, `:108-117`) | `Address <адрес> exchange pause extended until <время>` | каждый раз |
| `pause-save-failed:<адрес>` | Паузу не удалось сохранить в базу (`healthMonitor.ts:265-283`) | `Could not store the pause of address <адрес>: <текст ошибки>. A restart may send requests to a blocked address` | 1 час |
| `database-write-failed` | Сбой записи; также раз в 60 с, пока запись висит (`healthMonitor.ts:213-219`, `src/database/klineFlusher.ts:46-61`) | `Database write failed: <текст ошибки без пароля>` | 60 с |
| `buffer-overflow` | Накопитель переполнен (`healthMonitor.ts:242-248`) | `Dropped <N> pending kline rows: the database has been unavailable for too long` | 60 с |
| `disk-space` | Свободно меньше 20% на корне файловой системы контейнера; проверка раз в 5 минут, первая — при запуске наблюдателя (`:13`, `:16`, `:143-163`, `:175`, `src/app/oiParserApp.ts:58`) | `Disk free space is <X>% (limit 20%)` | 1 час |
| `clock-drift` | Часы сервера расходятся с биржей больше чем на 250 мс; проверка при запуске и в каждом обслуживании, то есть раз в 5 минут (`healthMonitor.ts:14`, `:232-240`, `src/app/exchangeHousekeeping.ts:6-14`, `:102-114`) | `Server clock differs from the exchange by <N> ms (limit 250 ms)` | 1 час |

Гипотеза: процент свободного места, который видит приложение внутри контейнера, совпадает с процентом на диске сервера. Основание: нет, догадка (файловая система контейнера лежит на диске сервера). Как проверить: после выкладки прочитать свободное место корня изнутри контейнера приложения и сравнить с `df /` на сервере (только чтение).

Причины паузы адреса — `weightThreshold`, `rateLimited`, `banned`, `forbidden`, `failureBackoff`, `missingOnInterface` (`src/shared/oiParser.types.ts:10-17`). Возобновление адреса тревогой не сопровождается, только записью журнала (`healthMonitor.ts:221-226`).

Пока база не готова, наблюдатель не запущен: проверки места на диске и молчания биржи не идут. Так решено: тревога «база не готова» сама ведёт владельца на сервер.

Правила отправки (`src/telegram/alertSender.ts`):

- Подавление повтора — по ключу. Каждая успешная отправка по ключу увеличивает промежуток в четыре раза: у базового промежутка 60 с следующие уходят не раньше чем через 1, 4, 16 минут, дальше раз в час (`:22-23`, `:35-41`, `:156-166`); у базового промежутка в час и больше промежуток не растёт. Нулевой промежуток подавления не знает (`:284`). Разрежают только успешные отправки (`:137-140`).
- Серия по ключу сбрасывается после тишины дольше `max(2 × базовый промежуток, 2 минуты)`: новая беда после затишья сообщается сразу (`:24`, `:142-154`).
- Пока отправка этого ключа ещё идёт, повтор подавляется (`:157-159`, `:298`). Подавленная запись идёт на уровне debug (`:285-288`).
- Недоставленная тревога не теряется: она остаётся в списке повторов, первые 30 попыток идут раз в минуту, дальше раз в 10 минут (`:18-20`, `:51-53`, `:168-233`, `:235-251`). Пока она ждёт, новый текст того же ключа заменяет старый, а не отправляется отдельно (`:277-282`). К доставленной с опозданием больше минуты дописывается время возникновения: `(raised at <время>)` (`:21`, `:43-49`). После восстановления Telegram ожидавшие тревоги доходят с задержкой до 10 минут (принято).
- Срок одной отправки — 15 с (`:17`, `:108-121`).
- Отправки идут одной цепочкой, по одной (`:102`, `:299`); каждый чат из `TELEGRAM_CHAT_ID_LIST` получает сообщение отдельно, сбой одного не мешает другим (`:71-91`).
- Без `TELEGRAM_BOT_TOKEN` тревоги только пишутся в журнал; при создании отправителя выдаётся предупреждение (`:104-106`, `:292-296`).
- Отправка без запуска опроса Telegram: библиотека используется только как отправитель (`:55-69`). Настоящая отправка вживую не проверена: нет ключа бота.

## Что приёмка берёт из сводки

См. `docs/plan.md`, раздел 9 (таблица «откуда снимается»).

# OpenCode Session stats

Плагин для OpenCode Desktop: скорость ответа, стоимость сессии и попадание в кэш прямо над полем ввода и в шапке сессии. Плюс Context+: стоимость и текущая скорость во вкладке Контекст.

| Карточка деталей при наведении | Страница настроек |
| --- | --- |
| ![Карточка деталей над нижним виджетом](docs/screenshots/details-hover.png) | ![Страница настроек Session stats](docs/screenshots/settings.png) |

![Строка стоимости и скорости во вкладке Контекст](docs/screenshots/context-plus-tab.png)

## Возможности

- **Нижний виджет над полем ввода.** Токенов в секунду, стоимость и кэш. Перетаскивается мышью между левым краем, центром и правым краем; положение запоминается. Шеврон справа открывает карточку деталей.
- **Верхний виджет в шапке сессии.** Те же три показателя рядом с кнопками шапки.
- **Карточка деталей.** Открывается при наведении на нижний виджет или на чип в шапке, а также по клику (клик закрепляет карточку). Внутри: скорость сейчас или за последний шаг, средняя скорость, стоимость, попадание в кэш, токены последнего шага и ссылка `Настройки статистики`.
- **Страница настроек.** Боковое меню настроек → `Статистика сессии` (или ссылка из карточки деталей). Можно скрыть верхний и нижний виджеты по отдельности, отключить скорость, стоимость, кэш или наведение, выбрать положение нижнего виджета.
- **Скорость.** Во время ответа — живая оценка по потоку текста и рассуждений. После шага — точные токены ответа и рассуждений за время от первого токена до конца стриминга.
- **Стоимость.** Стоимость от сервера, а если сервер сообщает `$0` (OpenCode Go) — оценка по ценам каталога моделей `/api/model` и расходу токенов в сообщениях. Оценка помечается знаком `~`.
- **Кэш.** Тот же процент, что во вкладке Контекст: доля чтения кэша в общем входе. В интерфейсе: `cache 98.74%` на английском и `кэш 98.74%` на русском.
- **Context+.** Добавляет во вкладку Контекст строку `Стоимость` и `Скорость` (обновляется во время ответа) и собственное кольцо использования в шапке с тем же всплывающим меню.

## Установка

Нужны OpenCode Desktop с поддержкой плагинов (контракт 1.22, проверено на версии 2.6.4) и `git`.

**Windows (PowerShell), одна команда без git:**

```powershell
irm https://raw.githubusercontent.com/Kingoff8/opencode-session-stats/main/install.ps1 | iex
```

**macOS и Linux, одна команда без git:**

```bash
curl -fsSL https://raw.githubusercontent.com/Kingoff8/opencode-session-stats/main/install.sh | bash
```

**Из клона репозитория** (так доступны флаги установщика):

```powershell
git clone https://github.com/Kingoff8/opencode-session-stats.git; cd opencode-session-stats; powershell -ExecutionPolicy Bypass -File .\install.ps1
```

```bash
git clone https://github.com/Kingoff8/opencode-session-stats.git && cd opencode-session-stats && ./install.sh
```

Затем перезапустите OpenCode Desktop и нажмите `Enable` в запросах `Enable plugin "Session stats"?` и `Enable plugin "Context+"?`. Без подтверждения плагины не запускаются. После обновления файлов плагина приложение попросит подтвердить их заново.

Параметры установщика:

| Задача | Windows | macOS и Linux |
| --- | --- | --- |
| Только Session stats, без замены встроенного Context | `-NoContext` | `--no-context` |
| Удалить оба плагина | `-Uninstall` | `--uninstall` |
| Указать папку приложения вручную | `-AppDir <путь>` | `--dir=<путь>` |

Флаги работают при запуске локального скрипта из клона. Для установки без git параметры не нужны; в bash их можно передать так: `curl -fsSL https://raw.githubusercontent.com/Kingoff8/opencode-session-stats/main/install.sh | bash -s -- --no-context`.

## Куда ставятся файлы

Установщик сам находит канал: `rune-opencode.stable`, `rune-opencode.beta` или `rune-opencode`.

| | Session stats | Context+ |
| --- | --- | --- |
| Windows | `%APPDATA%\rune-opencode.stable\plugins\session-stats` | `%APPDATA%\rune-opencode.stable\plugins-override\context` |
| macOS | `~/Library/Application Support/rune-opencode.stable/plugins/session-stats` | `~/Library/Application Support/rune-opencode.stable/plugins-override/context` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/rune-opencode.stable/plugins/session-stats` | `${XDG_CONFIG_HOME:-~/.config}/rune-opencode.stable/plugins-override/context` |

## Про Context+

Context+ — это встроенный плагин Context из OpenCode Desktop 2.6.4 с добавленной строкой стоимости и скорости ([NOTICE](docs/CONTEXT-PLUS-NOTICE.md)). Он кладётся в `plugins-override/context` и заменяет встроенный плагин с тем же `id`, поэтому OpenCode один раз спрашивает подтверждение и помечает его как override. Взамен встроенного кольца в шапке Context+ рисует собственное.

Если Context+ не нужен, установите только Session stats (`-NoContext` или `--no-context`) либо удалите папку `plugins-override/context` и перезапустите приложение: вернётся встроенный Context. Если новая версия OpenCode изменит API встроенного Context, Context+ может отставать от неё до обновления.

## Как считаются цифры

- **Живая скорость:** суммарная длина фрагментов `session.text.delta` и `session.reasoning.delta`, делённая на 4, за время с первого фрагмента. Обновление каждые 250 миллисекунд; если поток замолчал более чем на 1,5 секунды, оценка скрывается.
- **Скорость шага:** токены ответа и рассуждений из последнего сообщения ассистента, делённые на время от `firstToken` до `streamed`. Если рассуждения скрыты или время слишком короткое, берётся время от `created` до `streamed`.
- **Средняя скорость:** те же токены и время по всем подходящим сообщениям на странице из 100 последних сообщений.
- **Стоимость:** стоимость сессии от сервера, если она больше нуля. Иначе сумма стоимостей сообщений, а для сообщений с нулевой стоимостью — оценка по `/api/model` с учётом порогов размера контекста и цен кэша. Страниц сообщений читается не больше шести.
- **Кэш:** ответ `/api/experimental/session/:id/context/usage`: `cache.session.cacheRead`, делённый на сумму `input`, `cacheRead` и `cacheWrite`, с двумя знаками после запятой. Если эндпоинт недоступен, используется процент последнего шага.

## Разработка

```text
plugins/session-stats/   плагин Desktop: init.js, plugin.toml, locales, icons
plugins/context-plus/    Context+: init.js, stats.js, tab.js и остальные модули встроенного Context
tests/                   тесты логики на Node
docs/                    скриншоты и NOTICE для Context+
install.ps1, install.sh  установщики
```

Тесты:

```bash
node tests/test-session-stats.js
node tests/test-context-stats.js
```

## Благодарности

- Спасибо [OpenCode](https://github.com/anomalyco/opencode) за приложение и открытый исходный код. Context+ основан на встроенном плагине Context из OpenCode Desktop 2.6.4 (лицензия MIT).
- Плагин, тесты и документация написаны вместе с OpenCode — ИИ-агентом для разработки (модель DeepSeek V4.1 Flash), он указан соавтором в истории коммитов.
- Автор: Александр ([Kingoff8](https://github.com/Kingoff8)).

## Лицензия

[MIT](LICENSE).

## English summary

Session stats is a plugin for OpenCode Desktop that shows tokens per second, session cost and cache hit in a draggable pill above the composer and in the session header, with a hover details popup and a settings page. Context+ adds session cost and current tokens per second to the built-in Context tab. Install with `install.ps1` on Windows or `install.sh` on macOS and Linux, restart OpenCode Desktop and confirm the plugin prompts. Licensed under MIT.

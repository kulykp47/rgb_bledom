# RGB BLEDOM — Web Bluetooth RGB LED Controller

[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-22d37a?style=flat-square)](./index.html)
[![Vanilla JS](https://img.shields.io/badge/JavaScript-Vanilla%20JS-f7df1e?style=flat-square&logo=javascript&logoColor=000)](./js/app.js)
[![Web Bluetooth API](https://img.shields.io/badge/API-Web%20Bluetooth-0082fc?style=flat-square&logo=bluetooth&logoColor=fff)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API)

**[Русский](#русский) · [English](#english)**

---

## Русский

Лёгкое веб-приложение на чистом **HTML, CSS и Vanilla JavaScript** без фреймворков и сборщиков для управления Bluetooth RGB LED-лентами на контроллерах **LEDBLE**, **Triones**, **ELK-BLEDOM**, **MELK** и совместимых BLE-контроллерах напрямую из браузера через **Web Bluetooth API**. Работает сразу при открытии `index.html` из локальной папки без сервера.

### Возможности

- **Избранные ленты с пользовательскими названиями и фиксированным MAC-адресом:**
  - Сохраняйте конкретные ленты в избранное с понятными названиями (например, «Подсветка стола», «Спальня», «ТВ») и фиксированным MAC-адресом (`AA:BB:CC:DD:EE:FF`).
  - Автоматическая привязка к идентификатору устройства Web Bluetooth (`device.id`) и BLE-имени контроллера, сохранение порядка каналов RGB отдельно для каждой избранной ленты, редактирование и удаление (всё хранится в `localStorage`).
  - Быстрое переключение и переподключение к избранным лентам в один клик (через кеш сессии / `getDevices()` или предфильтрованный выбор устройства).
- **Два режима поиска BLE-устройств:**
  - **Быстрый поиск** по популярным префиксам (`LEDBLE`, `Triones`, `ELK-BLEDOM`, `MELK`, `QHM`, `LED`).
  - **Все BLE** (`acceptAllDevices: true`) для недорогих контроллеров с нестандартными именами.
- **Автоопределение протокола после подключения:**
  - Автоматическое сканирование GATT-сервисов и выбор профиля **LEDBLE / Triones** или **ELK-BLEDOM**.
  - **Ручной fallback-режим** — если стандартный профиль не найден, открывается дерево GATT-характеристик для выбора любой характеристики с поддержкой записи.
- **Надёжная передача пакетов:**
  - Сериализованная очередь записи GATT + троттлинг **70 мс** (leading + trailing edge) с гарантированной доставкой финального значения при движении по цветовому кругу и ползункам.
  - Автоматический выбор `writeValueWithoutResponse()` с фолбэком на `writeValueWithResponse()` / `writeValue()`.
  - Обработка разрыва соединения `gattserverdisconnected` с мягким автопереподключением и кнопкой быстрого переподключения.
- **Управление светом и эффектами:**
  - Кнопка питания с динамическим свечением в цвет текущей ленты.
  - Плавный интерактивный **Color Wheel на `<canvas>`** (поддержка мыши и touch-жестов) + редактируемый HEX и RGB-индикатор.
  - Регулировка яркости (1–100%).
  - **8 быстрых пресетов** с возможностью перезаписать любой пресет текущим цветом (сохранение в `localStorage`).
  - **16 встроенных динамических эффектов** (плавные переливы, пульсации, стробоскопы, резкая смена цветов) с фильтрацией по категориям и регулировкой скорости.
- **Калибровка и таймер сна:**
  - Переключение порядка каналов (`RGB`, `RBG`, `GRB`, `GBR`, `BRG`, `BGR`) с сохранением в `localStorage`.
  - Таймер автовыключения (`15 / 30 / 60 мин` + произвольное время до 720 мин) с обратным отсчётом в шапке и карточке таймера.
- **Сворачиваемая консоль отладки BLE (GATT & HEX):**
  - Интерактивное дерево всех GATT Services и Characteristics с их флагами (`read`, `write`, `writeWithoutResponse`, `notify`, `indicate`).
  - Лог отправленных HEX-пакетов с временными метками (копирование и очистка).
  - Ручная отправка произвольных HEX-пакетов (например, `CC 23 33`).

### Поддерживаемые протоколы BLE

В `optionalServices` запрашиваются 16-битные и полные 128-битные UUID: `0xffe5`, `0xffd5`, `0xfff0`, `0xffe0`, `0xae00`.

#### Профиль A — LEDBLE / Triones

- **Services:** `0xFFD5` или `0xFFE5`
- **Write Characteristics:** `0xFFD9` или `0xFFE9`

| Команда | Байтовый пакет (HEX) | Примечание |
| --- | --- | --- |
| Включить | `CC 23 33` | Питание ON |
| Выключить | `CC 24 33` | Питание OFF |
| Статический цвет | `56 R G B 00 F0 AA` | Яркость применяется программным масштабированием `R, G, B` |
| Встроенный режим | `BB MODE SPEED 44` | `MODE`: `0x25..0x38`, `SPEED`: `0x01` (быстро) .. `0x1F` (медленно) |

#### Профиль B — ELK-BLEDOM

- **Service:** `0xFFF0`
- **Write Characteristic:** `0xFFF3`

| Команда | Байтовый пакет (HEX) | Примечание |
| --- | --- | --- |
| Включить | `7E 00 04 F0 00 01 FF 00 EF` | Питание ON |
| Выключить | `7E 00 04 00 00 00 FF 00 EF` | Питание OFF |
| Статический цвет | `7E 00 05 03 R G B 00 EF` | Порядок каналов учитывается автоматически |
| Яркость | `7E 00 01 VAL 00 00 00 00 EF` | `VAL`: `0x00..0x64` (0–100%) |
| Встроенный режим | `7E 00 03 MODE 03 00 00 00 EF` | `MODE`: `0x87..0x9C` |
| Скорость эффекта | `7E 00 02 VAL 00 00 00 00 EF` | `VAL`: `0x00..0x64` (0–100%) |

### Архитектура проекта

```text
rgb_bledom/
├── index.html          # Семантическая разметка приложения (работает напрямую по file://)
├── styles.css          # Mobile-first тёмная тема, glassmorphism, динамическая подсветка
├── js/
│   ├── protocols.js    # Протоколы BLE (Triones / ELK-BLEDOM), перестановка RGB, HEX-парсер
│   ├── ble.js          # Класс BleLedController (Web Bluetooth, избранные, очередь, троттлинг)
│   ├── ui.js           # Canvas ColorWheel, карточки избранного, рендер GATT-дерева и логов
│   └── app.js          # Координация состояния, избранных лент, localStorage и таймера
└── README.md
```

### Быстрый запуск

Локальный сервер **не требуется** — скрипты подключаются без CORS-ограничений и работают напрямую из папки:

1. Скачайте последний релиз (`Source code (zip)`) и распакуйте архив.
2. Просто откройте файл **`index.html`** двойным кликом в **Google Chrome, Microsoft Edge, Brave или Opera**.

*(При желании приложение также можно открыть через `http://localhost:8080` или опубликовать через **GitHub Pages**: `Settings → Pages → Deploy from a branch: main / root`.)*

### Совместимость браузеров

| Браузер / Платформа | Поддержка Web Bluetooth | Примечание |
| --- | --- | --- |
| Chrome / Edge / Brave / Opera (Windows, macOS, Linux, Android) | Полная | Рекомендуемая среда |
| Chrome на Linux | Может требовать флаг | `chrome://flags/#enable-experimental-web-platform-features` |
| Safari (macOS / iOS) | Нет | Web Bluetooth не реализован в Safari |
| Firefox | Нет | Web Bluetooth не реализован в Firefox |

### Решение частых проблем

- **Контроллер не находится через «Подключить»:** нажмите **«Все BLE»**, чтобы увидеть устройства с нестандартными именами.
- **Несколько одинаковых лент дома:** добавьте каждую в **«Избранные ленты»**, укажите понятное название и её фиксированный MAC-адрес (`AA:BB:CC:DD:EE:FF`).
- **Перепутаны цвета (например, красный светится зелёным):** откройте блок **«Калибровка RGB»** и переключите порядок каналов (`GRB`, `BRG`, `BGR` и др.) — настройка сохраняется отдельно для избранной ленты.
- **Неизвестный контроллер подключился, но не реагирует:** разверните **«Консоль отладки BLE»**, выберите другую характеристику с флагом `write` / `writeNoResp`, попробуйте переключить профиль пакетов или отправьте тестовый HEX-пакет вручную.

---

## English

A zero-dependency web application built with pure **HTML, CSS, and Vanilla JavaScript** for controlling Bluetooth RGB LED strips (**LEDBLE**, **Triones**, **ELK-BLEDOM**, **MELK**, and compatible BLE controllers) directly from the browser via the **Web Bluetooth API**. Works straight out of the box by double-clicking `index.html` with no local server required.

### Features

- **Favorite LED Strips (Custom Names & Fixed MAC Addresses):**
  - Save specific LED strips to Favorites with custom labels (e.g., "Desk Backlight", "Bedroom", "TV") and their fixed MAC address (`AA:BB:CC:DD:EE:FF`).
  - Automatically binds to Web Bluetooth `device.id` and BLE advertised name on connect, remembers per-strip RGB channel order, and supports editing & deletion (persisted in `localStorage`).
  - Quick reconnect/switching from favorite cards (using session cache / `getDevices()` or pre-filtered BLE picker).
- **Dual BLE Device Discovery:**
  - **Quick Scan** filtered by common controller prefixes (`LEDBLE`, `Triones`, `ELK-BLEDOM`, `MELK`, `QHM`, `LED`).
  - **All BLE Devices** (`acceptAllDevices: true`) for inexpensive generic controllers with non-standard advertising names.
- **Automatic Protocol Detection:**
  - Automatically inspects GATT primary services and selects either **Profile A (LEDBLE / Triones)** or **Profile B (ELK-BLEDOM)**.
  - **Manual Fallback Mode** — if no known profile matches, opens the GATT tree so you can manually choose any writable characteristic for debugging.
- **Reliable Packet Delivery:**
  - Serialized GATT write queue + **70 ms** leading/trailing throttling to prevent BLE buffer overflows while guaranteeing final values are always delivered.
  - Uses `writeValueWithoutResponse()` when supported, with automatic fallback to `writeValueWithResponse()` / `writeValue()`.
  - Handles `gattserverdisconnected` events with gentle auto-reconnect and a one-click Quick Reconnect bar.
- **Lighting Controls & Dynamic Effects:**
  - Power toggle button with dynamic glow matching the active strip color.
  - Smooth interactive **`<canvas>` Color Wheel** (mouse & touch via Pointer Events) with editable HEX input and live RGB readout.
  - Brightness slider (1–100%).
  - **8 Quick Presets** — apply instantly or overwrite any preset with the current color (persisted in `localStorage`).
  - **16 Built-in Effects** (7-color crossfade, pulses, strobes, jumping modes) with category filters and speed control.
- **RGB Calibration & Sleep Timer:**
  - Switchable channel order (`RGB`, `RBG`, `GRB`, `GBR`, `BRG`, `BGR`) persisted in `localStorage`.
  - Auto-off sleep timer (`15 / 30 / 60 min` + custom duration up to 720 min) with live countdown.
- **Collapsible BLE Debug Console (GATT & HEX):**
  - Interactive GATT Services & Characteristics explorer with property badges (`read`, `write`, `writeWithoutResponse`, `notify`, `indicate`).
  - Timestamped HEX packet log with copy & clear actions.
  - Manual raw HEX packet sender (e.g. `CC 23 33`).

### Supported BLE Protocols

`optionalServices` requests both 16-bit and full 128-bit UUIDs for `0xffe5`, `0xffd5`, `0xfff0`, `0xffe0`, and `0xae00`.

#### Profile A — LEDBLE / Triones

- **Services:** `0xFFD5` or `0xFFE5`
- **Write Characteristics:** `0xFFD9` or `0xFFE9`

| Command | Byte Packet (HEX) | Notes |
| --- | --- | --- |
| Power ON | `CC 23 33` | Turns strip on |
| Power OFF | `CC 24 33` | Turns strip off |
| Static Color | `56 R G B 00 F0 AA` | Brightness applied via software scaling of `R, G, B` |
| Built-in Mode | `BB MODE SPEED 44` | `MODE`: `0x25..0x38`, `SPEED`: `0x01` (fastest) .. `0x1F` (slowest) |

#### Profile B — ELK-BLEDOM

- **Service:** `0xFFF0`
- **Write Characteristic:** `0xFFF3`

| Command | Byte Packet (HEX) | Notes |
| --- | --- | --- |
| Power ON | `7E 00 04 F0 00 01 FF 00 EF` | Turns strip on |
| Power OFF | `7E 00 04 00 00 00 FF 00 EF` | Turns strip off |
| Static Color | `7E 00 05 03 R G B 00 EF` | Respects selected RGB channel order |
| Brightness | `7E 00 01 VAL 00 00 00 00 EF` | `VAL`: `0x00..0x64` (0–100%) |
| Built-in Mode | `7E 00 03 MODE 03 00 00 00 EF` | `MODE`: `0x87..0x9C` |
| Effect Speed | `7E 00 02 VAL 00 00 00 00 EF` | `VAL`: `0x00..0x64` (0–100%) |

### Project Structure

```text
rgb_bledom/
├── index.html          # Semantic HTML5 markup (runs directly via file://)
├── styles.css          # Mobile-first dark glassmorphism theme & dynamic accent glow
├── js/
│   ├── protocols.js    # BLE protocol packet builders (Triones / ELK-BLEDOM), RGB remap, HEX parser
│   ├── ble.js          # BleLedController (Web Bluetooth, favorite reconnect, write queue, throttling)
│   ├── ui.js           # Canvas ColorWheel, favorite strip cards, GATT tree & log renderers
│   └── app.js          # State management, Favorites, localStorage persistence, sleep timer & UI wiring
└── README.md
```

### Quick Start

**No local web server required** — scripts load cleanly over `file://` with zero CORS issues:

1. Download the latest release (`Source code (zip)`) and extract the folder.
2. Double-click **`index.html`** to open it directly in **Google Chrome, Microsoft Edge, Brave, or Opera**.

*(You can also serve it over `http://localhost:8080` or deploy via **GitHub Pages**: `Settings → Pages → Deploy from a branch: main / root`.)*

### Browser Compatibility

| Browser / Platform | Web Bluetooth Support | Notes |
| --- | --- | --- |
| Chrome / Edge / Brave / Opera (Windows, macOS, Linux, Android) | Full | Recommended |
| Chrome on Linux | May require flag | Enable `chrome://flags/#enable-experimental-web-platform-features` if needed |
| Safari (macOS / iOS) | Not supported | Web Bluetooth is not supported in Safari |
| Firefox | Not supported | Web Bluetooth is not supported in Firefox |

### Troubleshooting

- **Controller does not appear in Quick Scan:** use **All BLE** (`acceptAllDevices: true`) to list devices with custom names.
- **Multiple identical LED strips:** add each strip to **Favorites** with a custom name and its fixed MAC address (`AA:BB:CC:DD:EE:FF`).
- **Wrong colors (e.g. Red displays as Green):** adjust the channel order (`GRB`, `BRG`, `BGR`, etc.) in the **RGB Calibration** panel — saved automatically per favorite strip.
- **Unknown controller connects but does not respond:** open the **BLE Debug Console**, select another writable characteristic (`write` / `writeNoResp`), switch protocol override, or send a test HEX packet manually.

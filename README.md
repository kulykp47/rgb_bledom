# RGB BLEDOM — Portable Windows App & Web Bluetooth RGB LED Controller

[![Windows Portable](https://img.shields.io/badge/Windows-Portable%20.exe-0078d4?style=flat-square&logo=windows&logoColor=fff)](#windows-портативное-приложение-без-установки)
[![Electron](https://img.shields.io/badge/Desktop-Electron-47848f?style=flat-square&logo=electron&logoColor=fff)](./electron/main.js)
[![Web Bluetooth API](https://img.shields.io/badge/API-Web%20Bluetooth-0082fc?style=flat-square&logo=bluetooth&logoColor=fff)](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API)

**[Русский](#русский) · [English](#english)**

---

## Русский

Портативное настольное приложение для **Windows (без установки)** и лёгкое веб-приложение для управления Bluetooth RGB LED-лентами на контроллерах **LEDBLE**, **Triones**, **ELK-BLEDOM**, **MELK** и совместимых BLE-контроллерах.

### Возможности

- **Портативное приложение для Windows (без установки):**
  - Запускается напрямую из одного файла **`RGB-BLEDOM-Portable-*.exe`** (или из распакованной папки **`RGB-BLEDOM-Portable-*-win-x64.zip`**) — не требует установщика, прав администратора и не засоряет реестр.
  - Все настройки (цвет, яркость, 8 пресетов, избранные эффекты, калибровка RGB, тема, язык и размер окна) автоматически сохраняются **внутри приложения** (во внутреннем хранилище Electron `userData`) — никакие внешние конфиг-файлы рядом с `.exe` или на рабочем столе не создаются.
  - Встроенное окно **«Настройки»** (`Ctrl+,` или иконка шестерёнки в шапке): переключение темы оформления (**Системная** по умолчанию / Светлая / Тёмная), переключение языка интерфейса (**Системный** по умолчанию / Русский / English), автопереподключение Bluetooth и **очистка конфига** с возвратом всех параметров к значениям по умолчанию.
  - Адаптивное оформление окна (светлый и тёмный titlebar), встроенный поиск BLE-устройств с быстрым переключением **«LED-ленты / Все BLE»**, без консоли отладки и без троттлинга в свёрнутом состоянии (динамический цикл двух цветов работает плавно даже при свёрнутом окне).
- **Два режима поиска BLE-устройств:**
  - **Быстрый поиск** по популярным префиксам (`LEDBLE`, `Triones`, `ELK-BLEDOM`, `MELK`, `QHM`, `LED`).
  - **Все BLE** для контроллеров с нестандартными именами.
- **Автоопределение протокола после подключения:**
  - Автоматическое сканирование GATT-сервисов и выбор профиля **LEDBLE / Triones**, **ELK-BLEDOM** или совместимой характеристики записи.
- **Надёжная передача пакетов:**
  - Сериализованная очередь записи GATT + троттлинг **70 мс** (leading + trailing edge) с гарантированной доставкой финального значения при движении по цветовому кругу и ползункам.
  - Автоматический выбор `writeValueWithoutResponse()` с фолбэком на `writeValueWithResponse()` / `writeValue()`.
  - Обработка разрыва соединения `gattserverdisconnected` с мягким автопереподключением и кнопкой быстрого переподключения без повторного поиска.
- **Управление светом и эффектами:**
  - Кнопка питания с динамическим свечением в цвет текущей ленты.
  - Плавный интерактивный **Color Wheel на `<canvas>`** (поддержка мыши и touch-жестов) + редактируемый HEX и RGB-индикатор.
  - Регулировка яркости (1–100%).
  - **8 быстрых пресетов** с возможностью перезаписать любой пресет текущим цветом.
  - **Динамический цикл двух цветов (Цвет 1 ⇄ Цвет 2):** плавный зацикленный переход от первого цвета ко второму и обратно с отдельной яркостью (1–100%) для каждого цвета (яркость плавно меняется синхронно с цветом), регулировкой скорости и кнопкой «С круга».
  - **Избранные пользовательские эффекты:** сохраняйте свои наборы (Цвет 1, Цвет 2, обе яркости и скорость). Нажатие на избранный эффект загружает его настройки в редактор **без немедленного запуска**, чтобы вы могли при желании скорректировать параметры и запустить кнопкой «Запустить».
- **Калибровка и таймер сна:**
  - Переключение порядка каналов (`RGB`, `RBG`, `GRB`, `GBR`, `BRG`, `BGR`) с автоматическим сохранением.
  - Таймер автовыключения (`15 / 30 / 60 мин` + произвольное время до 720 мин) с обратным отсчётом в шапке и карточке таймера.

### Windows: портативное приложение (без установки)

#### Готовая сборка
1. Скачайте из **Releases** (или артефактов **GitHub Actions → Build Windows Portable App**) один из вариантов:
   - **`RGB-BLEDOM-Portable-*-x64.exe`** — один портативный файл `.exe`, запускается двойным кликом без установки.
   - **`RGB-BLEDOM-Portable-*-win-x64.zip`** — портативная папка без самораспаковки (распакуйте куда угодно и запускайте `RGB BLEDOM.exe` мгновенно).
2. Запустите приложение и нажмите **«Подключить»** (убедитесь, что Bluetooth на ПК включён).

#### Локальная сборка из исходников
```bash
npm install
npm run build:win
```
Готовые портативные файлы появятся в папке `dist/`:
- `dist/RGB-BLEDOM-Portable-<version>-x64.exe`
- `dist/RGB-BLEDOM-Portable-<version>-win-x64.zip`

Для запуска в режиме разработки:
```bash
npm start
```

### Запуск в браузере (альтернатива)

Приложение по-прежнему работает напрямую в браузере **без локального сервера**:
1. Скачайте исходники и распакуйте архив.
2. Откройте файл **`index.html`** двойным кликом в **Google Chrome, Microsoft Edge, Brave или Opera**.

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

#### Профиль B — ELK-BLEDOM

- **Service:** `0xFFF0`
- **Write Characteristic:** `0xFFF3`

| Команда | Байтовый пакет (HEX) | Примечание |
| --- | --- | --- |
| Включить | `7E 00 04 F0 00 01 FF 00 EF` | Питание ON |
| Выключить | `7E 00 04 00 00 00 FF 00 EF` | Питание OFF |
| Статический цвет | `7E 00 05 03 R G B 00 EF` | Порядок каналов учитывается автоматически |
| Яркость | `7E 00 01 VAL 00 00 00 00 EF` | `VAL`: `0x00..0x64` (0–100%) |

### Архитектура проекта

```text
rgb_bledom/
├── index.html                        # Разметка интерфейса, модальных окон настроек и BLE
├── styles.css                        # Светлая и тёмная темы glassmorphism, динамическая подсветка
├── js/
│   ├── i18n.js                       # Локализация интерфейса (Русский / English / Системный)
│   ├── protocols.js                  # Протоколы BLE (Triones / ELK-BLEDOM), перестановка RGB
│   ├── ble.js                        # Класс BleLedController (Web Bluetooth, очередь, троттлинг)
│   ├── ui.js                         # Canvas ColorWheel, индикатор ленты, список BLE-устройств
│   └── app.js                        # Состояние, настройки, темы, внутреннее хранение, эффекты, таймер
├── electron/
│   ├── main.js                       # Главный процесс Electron, внутренний конфиг, нативные темы, BLE-поиск
│   └── preload.js                    # Безопасный IPC-мост (contextBridge)
├── assets/
│   ├── icon.ico                      # Мультиразрешенная иконка Windows (.ico)
│   └── icon.png                      # Иконка приложения (512×512 PNG)
├── .github/workflows/
│   └── build-windows.yml             # Автосборка Windows Portable (.exe и .zip)
├── package.json                      # Конфигурация Electron и electron-builder
└── README.md
```

### Решение частых проблем

- **Контроллер не находится через «Подключить»:** переключитесь на вкладку **«Все BLE»** в окне выбора устройств (или нажмите кнопку **«Все BLE»** в шапке), чтобы увидеть устройства с нестандартными именами.
- **Перепутаны цвета (например, красный светится зелёным):** откройте блок **«Калибровка RGB»** и переключите порядок каналов (`GRB`, `BRG`, `BGR` и др.).

---

## English

A **portable Windows desktop application (no installation required)** and lightweight web controller for Bluetooth RGB LED strips (**LEDBLE**, **Triones**, **ELK-BLEDOM**, **MELK**, and compatible BLE controllers).

### Features

- **Portable Windows Desktop App (Zero-Install):**
  - Runs directly from a single **`RGB-BLEDOM-Portable-*.exe`** executable (or extracted **`RGB-BLEDOM-Portable-*-win-x64.zip`** folder) — no installer wizard, no admin rights, no Registry entries.
  - All user settings (color, brightness, 8 quick presets, favorite effects, RGB channel order, theme, language, and window bounds) are stored **internally inside the application** (Electron `userData`) — no external config files are ever created next to the `.exe` or on your Desktop.
  - Built-in **Settings** modal (`Ctrl+,` or gear icon in header): switch theme (**System** default / Light / Dark), switch interface language (**System** default / Russian / English), toggle Bluetooth auto-reconnect, and **Clear Config** to reset everything back to defaults.
  - Adaptive frameless window chrome (light & dark titlebar), built-in BLE device picker modal with instant **LED Strips / All BLE** filter tabs, no debug console, and `backgroundThrottling: false` so two-color animations keep running smoothly even when minimized.
- **Dual BLE Device Discovery:**
  - **Quick Scan** filtered by common controller prefixes (`LEDBLE`, `Triones`, `ELK-BLEDOM`, `MELK`, `QHM`, `LED`).
  - **All BLE Devices** for generic controllers with non-standard advertising names.
- **Automatic Protocol Detection:**
  - Automatically inspects GATT primary services and selects **Profile A (LEDBLE / Triones)**, **Profile B (ELK-BLEDOM)**, or a fallback writable characteristic.
- **Reliable Packet Delivery:**
  - Serialized GATT write queue + **70 ms** leading/trailing throttling to prevent BLE buffer overflows while guaranteeing final values are delivered.
  - Uses `writeValueWithoutResponse()` when supported, with automatic fallback to `writeValueWithResponse()` / `writeValue()`.
  - Handles `gattserverdisconnected` events with gentle auto-reconnect and a one-click Quick Reconnect bar.
- **Lighting Controls & Dynamic Effects:**
  - Power toggle button with dynamic glow matching the active strip color.
  - Smooth interactive **`<canvas>` Color Wheel** (mouse & touch via Pointer Events) with editable HEX input and live RGB readout.
  - Brightness slider (1–100%) and **8 Quick Presets** with overwrite & reset support.
  - **Two-Color Dynamic Loop (Color 1 ⇄ Color 2):** smooth continuous ping-pong transition between two custom colors with independent per-color brightness (1–100%) interpolated alongside color, speed control, and "From Wheel" quick-copy.
  - **Favorite Custom Effects:** save your favorite two-color setups. Clicking a saved favorite loads its settings into the editor **without auto-starting**, so you can fine-tune parameters before pressing Start.
- **RGB Calibration & Sleep Timer:**
  - Switchable channel order (`RGB`, `RBG`, `GRB`, `GBR`, `BRG`, `BGR`).
  - Auto-off sleep timer (`15 / 30 / 60 min` + custom duration up to 720 min) with live countdown.

### Portable Windows App (No Installation)

#### Prebuilt Releases
1. Download either package from **GitHub Releases** (or **GitHub Actions → Build Windows Portable App** artifacts):
   - **`RGB-BLEDOM-Portable-*-x64.exe`** — single self-contained portable executable.
   - **`RGB-BLEDOM-Portable-*-win-x64.zip`** — unpacked portable folder (extract anywhere and launch `RGB BLEDOM.exe` instantly).
2. Launch the app and click **Connect** (make sure Windows Bluetooth is enabled).

#### Build Locally
```bash
npm install
npm run build:win
```
Outputs are written to `dist/`:
- `dist/RGB-BLEDOM-Portable-<version>-x64.exe`
- `dist/RGB-BLEDOM-Portable-<version>-win-x64.zip`

Run in development mode:
```bash
npm start
```

### Browser Mode (Optional)

You can still open **`index.html`** directly via `file://` in **Google Chrome, Microsoft Edge, Brave, or Opera** without a local server.

### Troubleshooting

- **Controller does not appear in Quick Scan:** switch to the **All BLE** tab in the device picker (or click **All BLE** in the header) to list devices with custom names.
- **Wrong colors (e.g. Red displays as Green):** adjust the channel order (`GRB`, `BRG`, `BGR`, etc.) in the **RGB Calibration** panel.

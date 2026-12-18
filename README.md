# RGB BLEDOM — Native Portable Windows Bluetooth LED Controller

[![Windows Portable](https://img.shields.io/badge/Windows-Portable%20.exe-0078d4?style=flat-square&logo=windows&logoColor=fff)](#windows-портативное-приложение-без-установки)
[![Rust + Slint](https://img.shields.io/badge/Built%20with-Rust%20%2B%20Slint-dea584?style=flat-square&logo=rust&logoColor=fff)](./Cargo.toml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg?style=flat-square)](./LICENSE)

**[Русский](#русский) · [English](#english)**

---

## Русский

Лёгкое нативное портативное приложение для **Windows (без установки)** на **Rust + Slint (`GPL-3.0-only`) + btleplug** для управления Bluetooth RGB LED-лентами на контроллерах **LEDBLE**, **Triones**, **ELK-BLEDOM**, **MELK** и совместимых BLE-контроллерах.

Потребление ОЗУ составляет всего **~20–50 МБ**, а само приложение поставляется в виде одного компактного портативного `.exe` без Chromium, Electron и каких-либо системных зависимостей.

### Возможности

- **Нативное портативное приложение для Windows (без установки):**
  - Один компактный файл **`RGB-BLEDOM-Portable-*.exe`** (или архив **`RGB-BLEDOM-Portable-*-win-x64.zip`**) без установщика, консоли отладки и прав администратора.
  - Защита от повторного запуска (**single-instance lock**) с активацией уже открытого окна.
  - Все настройки (цвет, яркость, 8 пресетов, избранные эффекты, калибровка RGB, тема, язык и геометрия окна) сохраняются строго в **`%APPDATA%\RGB BLEDOM\config.json`** — никакие файлы рядом с `.exe` или на рабочем столе не создаются.
  - Синхронизация тёмного и светлого заголовка окна Windows через **DWM (`DWMWA_USE_IMMERSIVE_DARK_MODE`)**, лёгкий GPU-рендерер **FemtoVG** с автоматическим фолбэком на **Software** рендерер.
  - Окно **«Настройки»** (`Ctrl+,` или иконка шестерёнки): тема оформления (**Системная** / Светлая / Тёмная), мгновенное переключение языка (**Системный** / Русский / English), переключатель автопереподключения Bluetooth и **очистка конфига** с двухшаговым подтверждением (удаляет `config.json` и не пересоздаёт его при немедленном закрытии).
- **Надёжная работа с Windows WinRT Bluetooth LE (`btleplug` + `tokio`):**
  - Живой поиск BLE-устройств в модальном окне с вкладками **«LED-ленты»** (префиксы `LEDBLE`, `Triones`, `ELK-BLEDOM`, `MELK`, `QHM`, `LED`) и **«Все BLE»**.
  - Автоопределение протокола после подключения: **Профиль A (LEDBLE / Triones)**, **Профиль B (ELK-BLEDOM)**, фолбэк `0xFFE0` / `0xAE00` или любая доступная характеристика записи.
  - Сериализованная очередь записи GATT с троттлингом **70 мс** (leading + trailing edge — финальное значение при отпускании круга/ползунка всегда доставляется) и автоматическим фолбэком `WithoutResponse` → `WithResponse`.
  - Контроль состояния Bluetooth-адаптера (аккуратный баннер, если Bluetooth выключен или отсутствует), обработка обрыва соединения с автопереподключением и баннером быстрого переподключения.
- **Управление светом и эффектами:**
  - Живой 24-диодный визуализатор светодиодной ленты и динамический цветовой акцент интерфейса (с контрастным затемнением акцента в светлой теме).
  - Кнопка питания со свечением под текущий цвет ленты.
  - Плавный интерактивный **цветовой круг (HSV Color Wheel)**, редактируемый HEX-ввод, копирование HEX в буфер обмена и индикатор `R · G · B`.
  - Ползунок яркости (`1–100%`) и **8 быстрых пресетов** с режимом перезаписи и сбросом.
  - **Динамические эффекты (Цвет 1 ⇄ Цвет 2):** плавный косинусный цикл с независимой яркостью `1–100%` для каждого цвета, выбором цвета из встроенного пикера / HEX / кнопкой «С круга», сменой местами (`⇄`) и экспоненциальной скоростью цикла (`18.0 с → 0.9 с`). Работает в фоновом потоке Tokio (**~12.5 FPS** атомарных BLE-пакетов) даже при свёрнутом окне.
  - **Избранные эффекты:** сохранение с названием, загрузка в редактор без автозапуска, перезапись (`↻`) и удаление (`×`).
  - **Калибровка RGB** (`RGB`, `RBG`, `GRB`, `GBR`, `BRG`, `BGR`) и **Таймер сна** (`15 / 30 / 60 мин` + произвольное время `1–720 мин` с обратным отсчётом в шапке и карточке).

### Windows: портативное приложение (без установки)

#### Готовая сборка
1. Скачайте из **Releases** (или артефактов **GitHub Actions → Build Windows Portable App**):
   - **`RGB-BLEDOM-Portable-*-x64.exe`** — один портативный файл `.exe`.
   - **`RGB-BLEDOM-Portable-*-win-x64.zip`** — портативный архив (`RGB BLEDOM.exe` + `LICENSE`).
2. Запустите файл и нажмите **«Подключить»** (убедитесь, что Bluetooth в Windows включён).

#### Локальная сборка из исходников
Требуется [Rust](https://rustup.rs/) (`stable`, MSVC toolchain на Windows):

```bash
cargo test
cargo build --release
```

Готовый портативный бинарник появится в `target/release/rgb-bledom.exe`.

### Поддерживаемые протоколы BLE

#### Профиль A — LEDBLE / Triones

- **Services:** `0xFFD5` или `0xFFE5`
- **Write Characteristics:** `0xFFD9` или `0xFFE9`

| Команда | Байтовый пакет (HEX) | Примечание |
| --- | --- | --- |
| Включить | `CC 23 33` | Питание ON |
| Выключить | `CC 24 33` | Питание OFF |
| Статический цвет / эффект | `56 R G B 00 F0 AA` | Яркость применяется программным масштабированием `R, G, B` |

#### Профиль B — ELK-BLEDOM

- **Service:** `0xFFF0`
- **Write Characteristic:** `0xFFF3`

| Команда | Байтовый пакет (HEX) | Примечание |
| --- | --- | --- |
| Включить | `7E 00 04 F0 00 01 FF 00 EF` | Питание ON |
| Выключить | `7E 00 04 00 00 00 FF 00 EF` | Питание OFF |
| Статический цвет | `7E 00 05 03 R G B 00 EF` | Порядок каналов учитывается автоматически |
| Яркость | `7E 00 01 VAL 00 00 00 00 EF` | `VAL`: `0x00..0x64` (0–100%) |
| Атомарный кадр эффекта | `7E 00 05 03 R' G' B' 00 EF` | Предмасштабированный RGB при аппаратной яркости 100% |

### Архитектура проекта

```text
rgb_bledom/
├── Cargo.toml                        # Манифест Rust (GPL-3.0-only, LTO/strip/opt-level=s)
├── build.rs                          # Компиляция .slint UI и встраивание assets/icon.ico
├── LICENSE                           # GNU General Public License v3.0
├── assets/
│   ├── icon.ico                      # Иконка Windows (.exe)
│   └── icon.png                      # Иконка окна (PNG)
├── ui/
│   ├── app.slint                     # Главное окно, адаптивная раскладка, шорткаты, тосты
│   ├── theme.slint                   # Светлая/тёмная темы и динамический акцент LED
│   ├── i18n.slint                    # Реактивные строки интерфейса (RU/EN)
│   ├── components.slint              # Карточки, кнопки, слайдеры, переключатели, иконки
│   ├── color_wheel.slint             # Интерактивный HSV Color Wheel
│   ├── led_strip.slint               # Визуализатор 24-диодной ленты
│   ├── light_panel.slint             # Левая панель: питание, круг, HEX/RGB, яркость, пресеты
│   ├── effects_panel.slint           # Динамический цикл Цвет 1 ⇄ Цвет 2 и избранное
│   ├── bottom_panels.slint           # Калибровка RGB и таймер сна
│   └── modals.slint                  # Настройки, поиск BLE и выбор цвета слота
├── src/
│   ├── main.rs                       # Точка входа Windows GUI + single-instance lock
│   ├── lib.rs                        # Экспорт модулей для тестов
│   ├── app_controller.rs             # Связь UI, фоновые потоки эффектов/таймера, буфер обмена
│   ├── color.rs                      # RGB/HEX/HSV, контрастный акцент, рендер круга
│   ├── protocols.rs                  # Пакеты Triones / ELK-BLEDOM, перестановка RGB, детектор GATT
│   ├── effects.rs                    # Экспоненциальная скорость и косинусная интерполяция
│   ├── config.rs                     # Хранение в %APPDATA%\RGB BLEDOM\config.json и валидация границ
│   ├── i18n.rs                       # Словари RU/EN и автоопределение системной локали
│   ├── ble/
│   │   ├── mod.rs                    # Команды, события, сортировка BLE-устройств
│   │   ├── queue.rs                  # Сериализованная очередь и 70 мс leading+trailing троттлинг
│   │   └── manager.rs                # Асинхронный BLE-менеджер на btleplug + tokio
│   └── platform/
│       ├── mod.rs                    # Платформенный фасад
│       ├── windows.rs                # Win32 single-instance, DWM dark mode, мониторы, реестр темы
│       └── stub.rs                   # Заглушка для Linux/macOS (разработка и тесты)
└── .github/workflows/
    └── build-windows.yml             # CI-сборка и релиз портативного Windows .exe и .zip
```

### Лицензия

Проект распространяется под лицензией **GNU General Public License v3.0 (`GPL-3.0-only`)** — см. [LICENSE](./LICENSE).

---

## English

A lightweight native **portable Windows desktop application (zero-install)** built with **Rust + Slint (`GPL-3.0-only`) + btleplug** for controlling Bluetooth RGB LED strips (**LEDBLE**, **Triones**, **ELK-BLEDOM**, **MELK**, and compatible BLE controllers).

Memory usage stays around **~20–50 MB RAM**, shipping as a single compact portable `.exe` with no Chromium, Electron, or external runtime dependencies.

### Features

- **Native Portable Windows App (Zero-Install):**
  - Runs directly from a single **`RGB-BLEDOM-Portable-*.exe`** executable (or extracted **`RGB-BLEDOM-Portable-*-win-x64.zip`** archive) — no installer, no console window, no admin rights.
  - **Single-instance lock** that activates the existing window on a second launch.
  - All user settings (color, brightness, 8 presets, favorite effects, RGB calibration, theme, language, and window bounds) are stored strictly in **`%APPDATA%\RGB BLEDOM\config.json`** — no files are ever created next to the `.exe` or on your Desktop.
  - Native Windows titlebar synchronized via **DWM (`DWMWA_USE_IMMERSIVE_DARK_MODE`)**, lightweight **FemtoVG** renderer with automatic **Software** fallback.
  - **Settings** modal (`Ctrl+,` or gear button): theme (**System** / Light / Dark), instant UI language switch (**System** / Russian / English), Bluetooth auto-reconnect toggle, and two-step **Clear Config** (deletes `config.json` and does not recreate it on immediate exit).
- **Reliable Windows WinRT Bluetooth LE (`btleplug` + `tokio`):**
  - Live BLE discovery modal with **LED Strips** (`LEDBLE`, `Triones`, `ELK-BLEDOM`, `MELK`, `QHM`, `LED`) and **All BLE** tabs.
  - Automatic GATT protocol detection: **Profile A (LEDBLE / Triones)**, **Profile B (ELK-BLEDOM)**, `0xFFE0` / `0xAE00` fallback, or any writable characteristic.
  - Serialized GATT write queue with **70 ms** leading + trailing edge throttling (final values on release are always delivered) and automatic `WithoutResponse` → `WithResponse` fallback.
  - Live Bluetooth adapter state banner (off / unavailable), unexpected disconnect handling with optional auto-reconnect and one-click Quick Reconnect banner.
- **Lighting Controls & Dynamic Effects:**
  - Live 24-diode virtual LED strip indicator and dynamic UI color accent (contrast-darkened automatically in light mode for legibility).
  - Power toggle button with dynamic glow, interactive **HSV Color Wheel**, editable HEX input with clipboard copy, `R · G · B` readout, brightness slider (`1–100%`), and **8 Quick Presets** with overwrite & reset.
  - **Two-Color Dynamic Loop (Color 1 ⇄ Color 2):** smooth cosine ping-pong transition with independent per-color brightness (`1–100%`), inline color picker / HEX / "From Wheel", swap (`⇄`), and exponential cycle speed (`18.0 s → 0.9 s`). Runs on a background Tokio task (**~12.5 FPS** atomic BLE writes) even when minimized.
  - **Favorite Effects:** save named setups, load into editor without auto-starting, overwrite (`↻`), and delete (`×`).
  - **RGB Calibration** (`RGB`, `RBG`, `GRB`, `GBR`, `BRG`, `BGR`) and **Sleep Timer** (`15 / 30 / 60 min` + custom `1–720 min` with live countdown).

### Build & Test Locally

Requires [Rust](https://rustup.rs/) (`stable`):

```bash
cargo test
cargo build --release
```

The portable Windows executable is written to `target/release/rgb-bledom.exe`.

### License

Licensed under the **GNU General Public License v3.0 (`GPL-3.0-only`)** — see [LICENSE](./LICENSE).

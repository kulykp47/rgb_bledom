use serde::{Deserialize, Serialize};

/// User-selected language setting (`system` follows OS locale).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum LanguageMode {
    #[default]
    System,
    Ru,
    En,
}

/// Resolved concrete UI language.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    Ru,
    En,
}

/// Detects the active UI language from an ordered list of BCP-47 / POSIX locale tags.
pub fn detect_system_language_from_list(locales: &[String]) -> Language {
    for raw in locales {
        let norm = raw.trim().to_ascii_lowercase().replace('_', "-");
        if norm.is_empty() {
            continue;
        }
        if norm == "ru" || norm.starts_with("ru-") {
            return Language::Ru;
        }
        if norm == "en" || norm.starts_with("en-") {
            return Language::En;
        }
    }
    Language::En
}

/// Queries the operating system preferred locales and resolves to `Ru` or `En`.
pub fn detect_system_language() -> Language {
    let locales: Vec<String> = sys_locale::get_locales().collect();
    if !locales.is_empty() {
        return detect_system_language_from_list(&locales);
    }
    if let Some(loc) = sys_locale::get_locale() {
        return detect_system_language_from_list(&[loc]);
    }
    Language::En
}

/// Resolves a [`LanguageMode`] into a concrete [`Language`].
pub fn resolve_language(mode: LanguageMode) -> Language {
    match mode {
        LanguageMode::System => detect_system_language(),
        LanguageMode::Ru => Language::Ru,
        LanguageMode::En => Language::En,
    }
}

/// Complete Russian dictionary (1-to-1 with `js/i18n.js` + native Bluetooth adapter messages).
pub const RU_ENTRIES: &[(&str, &str)] = &[
    ("doc.title", "RGB BLEDOM — Bluetooth пульт для LED-ленты"),
    ("brand.subtitle", "Bluetooth LED-контроллер"),
    ("header.status.connected", "Подключено"),
    ("header.status.connecting", "Подключение..."),
    ("header.status.disconnected", "Отключено"),
    ("header.meta.disconnected", "Подключите Bluetooth-ленту"),
    ("header.meta.connecting", "Поиск сервисов GATT"),
    ("header.btn.connect", "Подключить"),
    ("header.btn.allBle", "Все BLE"),
    ("header.btn.allBleTitle", "Показать все ближайшие BLE-устройства без фильтра по имени"),
    ("header.btn.disconnect", "Отключить"),
    ("header.btn.settings", "Настройки"),
    ("header.btn.settingsTitle", "Открыть настройки приложения (Ctrl+,)"),
    ("adapter.offTitle", "Bluetooth выключен"),
    (
        "adapter.offMessage",
        "Включите Bluetooth в параметрах Windows, чтобы найти и подключить LED-ленту.",
    ),
    ("adapter.unavailableTitle", "Bluetooth-адаптер недоступен"),
    (
        "adapter.unavailableMessage",
        "На этом ПК не найден активный Bluetooth LE адаптер. Подключите Bluetooth-адаптер или проверьте его состояние в системе.",
    ),
    ("adapter.retry", "Проверить"),
    ("reconnect.title", "Соединение потеряно"),
    ("reconnect.bodyPrefix", "Контроллер "),
    (
        "reconnect.bodySuffix",
        " отключился. Вы можете быстро восстановить связь без повторного поиска.",
    ),
    ("reconnect.btnReconnect", "Переподключить"),
    ("reconnect.btnDismiss", "Скрыть"),
    ("unsupported.title", "Несовместимый BLE-контроллер"),
    (
        "unsupported.body",
        "На выбранном устройстве не найдена характеристика для управления светодиодной лентой. Убедитесь, что выбрана именно RGB-лента (LEDBLE, Triones, ELK-BLEDOM, MELK).",
    ),
    ("strip.title", "ИНДИКАТОР СОСТОЯНИЯ ЛЕНТЫ"),
    ("strip.off", "Лента выключена"),
    ("strip.static", "Статический цвет {hex} · Яркость {brightness}%"),
    (
        "strip.loop",
        "Цикл {hex1} ({b1}%) ⇄ {hex2} ({b2}%) · {liveHex} ({liveBrightness}%)",
    ),
    ("light.title", "Управление светом"),
    ("light.subtitle", "Цвет, яркость и быстрые пресеты"),
    ("light.powerOn", "Включено"),
    ("light.powerOff", "Выключено"),
    ("light.copyHexTitle", "Копировать HEX"),
    ("light.brightness", "Яркость"),
    ("light.presets", "Быстрые пресеты"),
    ("light.presetEdit", "Перезаписать"),
    ("light.presetDone", "Готово"),
    ("light.presetReset", "Сбросить"),
    (
        "light.presetEditHint",
        "Нажмите на любой пресет ниже, чтобы сохранить в него текущий выбранный цвет.",
    ),
    ("light.presetSaveBadge", "Записать"),
    ("preset.warm-white", "Тёплый белый"),
    ("preset.cool-white", "Холодный белый"),
    ("preset.red", "Красный"),
    ("preset.orange", "Оранжевый"),
    ("preset.green", "Зелёный"),
    ("preset.cyan", "Голубой"),
    ("preset.blue", "Синий"),
    ("preset.violet", "Фиолетовый"),
    ("effects.title", "Динамические эффекты"),
    ("effects.subtitle", "Плавный цикл Цвет 1 ⇄ Цвет 2 с переходом яркости"),
    ("effects.swapTitle", "Поменять первый и второй цвет местами"),
    ("effects.start", "Запустить"),
    ("effects.stop", "Остановить"),
    ("effects.stopped", "Остановлен"),
    ("effects.pausedOff", "Пауза (питание выкл)"),
    ("effects.dir1to2", "Цвет 1 → Цвет 2"),
    ("effects.dir2to1", "Цвет 2 → Цвет 1"),
    ("effects.liveReadout", "{hex} · Яркость {brightness}%"),
    ("effects.color1", "Цвет 1"),
    ("effects.color2", "Цвет 2"),
    ("effects.fromWheel", "С круга"),
    ("effects.pickColor1Title", "Выбрать первый цвет"),
    ("effects.pickColor2Title", "Выбрать второй цвет"),
    ("effects.brightness1", "Яркость 1"),
    ("effects.brightness2", "Яркость 2"),
    ("effects.speed", "Скорость перехода"),
    ("effects.speedValue", "{speed}% · {sec} сек"),
    ("effects.favorites", "Избранные эффекты"),
    ("effects.addFavorite", "★ В избранное"),
    (
        "effects.favNamePlaceholder",
        "Название эффекта (напр.: Закат, Ночник, Неон)",
    ),
    ("effects.save", "Сохранить"),
    ("effects.cancel", "Отмена"),
    ("effects.favDefaultName", "Эффект #{index}"),
    (
        "effects.favEmpty",
        "Нажмите «★ В избранное», чтобы сохранить текущую пару цветов, яркости и скорость.",
    ),
    ("colorPicker.done", "Применить"),
    ("colorPicker.cancel", "Отмена"),
    ("calibration.title", "Калибровка RGB"),
    ("calibration.subtitle", "Порядок цветовых каналов ленты"),
    (
        "calibration.note",
        "Если при выборе красного лента светится зелёным или синим — переключите порядок каналов (настройка сохраняется автоматически).",
    ),
    ("timer.title", "Таймер сна"),
    ("timer.subtitle", "Автоматическое выключение ленты"),
    ("timer.min15", "15 мин"),
    ("timer.min30", "30 мин"),
    ("timer.min60", "60 мин"),
    ("timer.customPlaceholder", "Мин (1–720)"),
    ("timer.start", "Запустить"),
    ("timer.remaining", "До выключения"),
    ("timer.cancel", "Отменить"),
    ("blePicker.title", "Поиск Bluetooth-устройств"),
    ("blePicker.subtitle", "Выберите LED-ленту для подключения"),
    ("blePicker.connectingTo", "Подключение к «{name}»..."),
    ("blePicker.tabQuick", "LED-ленты"),
    ("blePicker.tabAll", "Все BLE"),
    ("blePicker.footerHint", "Список обновляется автоматически"),
    ("blePicker.cancel", "Отмена"),
    (
        "blePicker.emptyScanning",
        "Поиск ближайших Bluetooth-устройств... Убедитесь, что питание ленты включено, а Bluetooth на ПК активен.",
    ),
    (
        "blePicker.emptyHidden",
        "LED-контроллеры пока не найдены, но рядом обнаружено {count} др. BLE-устройств. Нажмите «Все BLE» выше, чтобы увидеть полный список.",
    ),
    ("blePicker.unnamed", "Безымянное BLE-устройство"),
    ("blePicker.select", "Выбрать"),
    ("ble.unknownDevice", "Неизвестное устройство"),
    ("ble.unsupportedController", "Несовместимый контроллер"),
    ("ble.errNoReconnect", "Нет сохранённого устройства для переподключения"),
    (
        "ble.errNoWriteChar",
        "Устройство не поддерживает управление (нет характеристики для записи).",
    ),
    ("ble.errConnectFailed", "Ошибка подключения Bluetooth"),
    ("settings.title", "Настройки"),
    ("settings.subtitle", "Оформление, язык и конфигурация приложения"),
    ("settings.close", "Закрыть"),
    ("settings.themeLabel", "Тема оформления"),
    ("settings.themeSystem", "Системная"),
    ("settings.themeLight", "Светлая"),
    ("settings.themeDark", "Тёмная"),
    (
        "settings.themeHintSystemDark",
        "Автоматически по теме системы (сейчас: тёмная)",
    ),
    (
        "settings.themeHintSystemLight",
        "Автоматически по теме системы (сейчас: светлая)",
    ),
    ("settings.themeHintLight", "Всегда использовать светлое оформление"),
    ("settings.themeHintDark", "Всегда использовать тёмное оформление"),
    ("settings.langLabel", "Язык интерфейса"),
    ("settings.langSystem", "Системный"),
    ("settings.langRu", "Русский"),
    ("settings.langEn", "English"),
    (
        "settings.langHintSystemRu",
        "Автоматически по языку системы (сейчас: Русский)",
    ),
    (
        "settings.langHintSystemEn",
        "Автоматически по языку системы (сейчас: English)",
    ),
    ("settings.langHintRu", "Интерфейс отображается на русском языке"),
    ("settings.langHintEn", "Интерфейс отображается на английском языке"),
    ("settings.autoReconnectLabel", "Автопереподключение Bluetooth"),
    (
        "settings.autoReconnectDesc",
        "Автоматически восстанавливать связь при неожиданном обрыве соединения",
    ),
    ("settings.configLabel", "Конфигурация приложения"),
    (
        "settings.configDescDesktop",
        "Конфигурация хранится внутри %APPDATA%\\RGB BLEDOM\\config.json — файлы рядом с программой и на рабочем столе не создаются.",
    ),
    ("settings.clearBtn", "Очистить конфиг"),
    (
        "settings.clearConfirmText",
        "Сбросить все сохранённые настройки (цвет, пресеты, избранные эффекты, калибровку, тему и язык) к значениям по умолчанию?",
    ),
    ("settings.clearConfirmCancel", "Отмена"),
    ("settings.clearConfirmYes", "Сбросить всё"),
    ("settings.versionTag", "RGB BLEDOM v{version}"),
    (
        "toast.connectedUnsupported",
        "Подключено к {name}, но характеристика управления не найдена",
    ),
    ("toast.connected", "Подключено к {name} ({profile})"),
    ("toast.disconnectedUnexpected", "Соединение с «{name}» прервано"),
    ("toast.disconnected", "Отключено от «{name}»"),
    ("toast.reconnectFailed", "Не удалось переподключиться: {err}"),
    ("toast.invalidHex", "Введите корректный HEX-цвет (например {example})"),
    ("toast.hexCopied", "Цвет {hex} скопирован"),
    ("toast.hexCurrent", "Текущий цвет: {hex}"),
    ("toast.presetUpdated", "Пресет «{name}» обновлён на {hex}"),
    ("toast.presetsReset", "Пресеты сброшены к значениям по умолчанию"),
    ("toast.colorsSwapped", "Цвет 1 и Цвет 2 поменяны местами"),
    ("toast.favSaved", "Эффект «{name}» сохранён в избранное"),
    (
        "toast.favLoaded",
        "Настройки «{name}» загружены — можно отрегулировать и нажать «Запустить»",
    ),
    ("toast.favUpdated", "Эффект «{name}» обновлён текущими настройками"),
    ("toast.favDeleted", "Эффект «{name}» удалён из избранного"),
    ("toast.channelOrder", "Порядок каналов установлен: {order}"),
    ("toast.timerCancelled", "Таймер автовыключения отменён"),
    ("toast.timerInvalid", "Укажите время таймера от 1 до 720 минут"),
    ("toast.timerExpired", "Таймер истёк — светодиодная лента выключена"),
    ("toast.timerStarted", "Таймер автовыключения установлен на {mins} мин"),
    ("toast.configCleared", "Конфигурация очищена и сброшена по умолчанию"),
];

/// Complete English dictionary (1-to-1 with `js/i18n.js` + native Bluetooth adapter messages).
pub const EN_ENTRIES: &[(&str, &str)] = &[
    ("doc.title", "RGB BLEDOM — Bluetooth LED Strip Controller"),
    ("brand.subtitle", "Bluetooth LED Controller"),
    ("header.status.connected", "Connected"),
    ("header.status.connecting", "Connecting..."),
    ("header.status.disconnected", "Disconnected"),
    ("header.meta.disconnected", "Connect a Bluetooth LED strip"),
    ("header.meta.connecting", "Discovering GATT services"),
    ("header.btn.connect", "Connect"),
    ("header.btn.allBle", "All BLE"),
    ("header.btn.allBleTitle", "Show all nearby BLE devices without name filtering"),
    ("header.btn.disconnect", "Disconnect"),
    ("header.btn.settings", "Settings"),
    ("header.btn.settingsTitle", "Open application settings (Ctrl+,)"),
    ("adapter.offTitle", "Bluetooth is turned off"),
    (
        "adapter.offMessage",
        "Enable Bluetooth in Windows Settings to scan for and connect to your LED strip.",
    ),
    ("adapter.unavailableTitle", "Bluetooth adapter unavailable"),
    (
        "adapter.unavailableMessage",
        "No active Bluetooth LE adapter was detected on this PC. Connect a Bluetooth adapter or check its status in Windows.",
    ),
    ("adapter.retry", "Check Again"),
    ("reconnect.title", "Connection lost"),
    ("reconnect.bodyPrefix", "Controller "),
    (
        "reconnect.bodySuffix",
        " disconnected. You can quickly restore the connection without scanning again.",
    ),
    ("reconnect.btnReconnect", "Reconnect"),
    ("reconnect.btnDismiss", "Dismiss"),
    ("unsupported.title", "Incompatible BLE Controller"),
    (
        "unsupported.body",
        "No writable LED control characteristic was found on the selected device. Make sure you chose an RGB LED strip (LEDBLE, Triones, ELK-BLEDOM, MELK).",
    ),
    ("strip.title", "LED STRIP STATUS"),
    ("strip.off", "Strip is off"),
    ("strip.static", "Static color {hex} · Brightness {brightness}%"),
    (
        "strip.loop",
        "Loop {hex1} ({b1}%) ⇄ {hex2} ({b2}%) · {liveHex} ({liveBrightness}%)",
    ),
    ("light.title", "Light Control"),
    ("light.subtitle", "Color, brightness, and quick presets"),
    ("light.powerOn", "On"),
    ("light.powerOff", "Off"),
    ("light.copyHexTitle", "Copy HEX"),
    ("light.brightness", "Brightness"),
    ("light.presets", "Quick Presets"),
    ("light.presetEdit", "Overwrite"),
    ("light.presetDone", "Done"),
    ("light.presetReset", "Reset"),
    (
        "light.presetEditHint",
        "Click any preset below to save the currently selected color into it.",
    ),
    ("light.presetSaveBadge", "Save"),
    ("preset.warm-white", "Warm White"),
    ("preset.cool-white", "Cool White"),
    ("preset.red", "Red"),
    ("preset.orange", "Orange"),
    ("preset.green", "Green"),
    ("preset.cyan", "Cyan"),
    ("preset.blue", "Blue"),
    ("preset.violet", "Violet"),
    ("effects.title", "Dynamic Effects"),
    ("effects.subtitle", "Smooth Color 1 ⇄ Color 2 loop with brightness transition"),
    ("effects.swapTitle", "Swap Color 1 and Color 2"),
    ("effects.start", "Start"),
    ("effects.stop", "Stop"),
    ("effects.stopped", "Stopped"),
    ("effects.pausedOff", "Paused (power off)"),
    ("effects.dir1to2", "Color 1 → Color 2"),
    ("effects.dir2to1", "Color 2 → Color 1"),
    ("effects.liveReadout", "{hex} · Brightness {brightness}%"),
    ("effects.color1", "Color 1"),
    ("effects.color2", "Color 2"),
    ("effects.fromWheel", "From Wheel"),
    ("effects.pickColor1Title", "Pick first color"),
    ("effects.pickColor2Title", "Pick second color"),
    ("effects.brightness1", "Brightness 1"),
    ("effects.brightness2", "Brightness 2"),
    ("effects.speed", "Transition Speed"),
    ("effects.speedValue", "{speed}% · {sec} s"),
    ("effects.favorites", "Favorite Effects"),
    ("effects.addFavorite", "★ Save Favorite"),
    (
        "effects.favNamePlaceholder",
        "Effect name (e.g., Sunset, Nightlight, Neon)",
    ),
    ("effects.save", "Save"),
    ("effects.cancel", "Cancel"),
    ("effects.favDefaultName", "Effect #{index}"),
    (
        "effects.favEmpty",
        "Click “★ Save Favorite” to save the current color pair, brightness levels, and speed.",
    ),
    ("colorPicker.done", "Apply"),
    ("colorPicker.cancel", "Cancel"),
    ("calibration.title", "RGB Calibration"),
    ("calibration.subtitle", "LED strip color channel order"),
    (
        "calibration.note",
        "If selecting red lights up green or blue, switch the channel order (saved automatically).",
    ),
    ("timer.title", "Sleep Timer"),
    ("timer.subtitle", "Automatic strip shut-off"),
    ("timer.min15", "15 min"),
    ("timer.min30", "30 min"),
    ("timer.min60", "60 min"),
    ("timer.customPlaceholder", "Min (1–720)"),
    ("timer.start", "Start"),
    ("timer.remaining", "Time remaining"),
    ("timer.cancel", "Cancel"),
    ("blePicker.title", "Bluetooth Device Scan"),
    ("blePicker.subtitle", "Select an LED strip to connect"),
    ("blePicker.connectingTo", "Connecting to “{name}”..."),
    ("blePicker.tabQuick", "LED Strips"),
    ("blePicker.tabAll", "All BLE"),
    ("blePicker.footerHint", "List updates automatically"),
    ("blePicker.cancel", "Cancel"),
    (
        "blePicker.emptyScanning",
        "Scanning for nearby Bluetooth devices... Make sure the strip is powered on and Bluetooth is enabled on your PC.",
    ),
    (
        "blePicker.emptyHidden",
        "No LED controllers found yet, but {count} other BLE devices are nearby. Click “All BLE” above to view the full list.",
    ),
    ("blePicker.unnamed", "Unnamed BLE Device"),
    ("blePicker.select", "Select"),
    ("ble.unknownDevice", "Unknown device"),
    ("ble.unsupportedController", "Incompatible controller"),
    ("ble.errNoReconnect", "No previous device to reconnect"),
    (
        "ble.errNoWriteChar",
        "Device does not support control (no writable characteristic found).",
    ),
    ("ble.errConnectFailed", "Bluetooth connection failed"),
    ("settings.title", "Settings"),
    ("settings.subtitle", "Appearance, language, and app configuration"),
    ("settings.close", "Close"),
    ("settings.themeLabel", "Theme"),
    ("settings.themeSystem", "System"),
    ("settings.themeLight", "Light"),
    ("settings.themeDark", "Dark"),
    (
        "settings.themeHintSystemDark",
        "Follows system appearance (currently: dark)",
    ),
    (
        "settings.themeHintSystemLight",
        "Follows system appearance (currently: light)",
    ),
    ("settings.themeHintLight", "Always use light appearance"),
    ("settings.themeHintDark", "Always use dark appearance"),
    ("settings.langLabel", "Language"),
    ("settings.langSystem", "System"),
    ("settings.langRu", "Русский"),
    ("settings.langEn", "English"),
    (
        "settings.langHintSystemRu",
        "Follows system language (currently: Russian)",
    ),
    (
        "settings.langHintSystemEn",
        "Follows system language (currently: English)",
    ),
    ("settings.langHintRu", "Interface is displayed in Russian"),
    ("settings.langHintEn", "Interface is displayed in English"),
    ("settings.autoReconnectLabel", "Bluetooth Auto-Reconnect"),
    (
        "settings.autoReconnectDesc",
        "Automatically try to reconnect if the connection drops unexpectedly",
    ),
    ("settings.configLabel", "Application Config"),
    (
        "settings.configDescDesktop",
        "Configuration is stored inside %APPDATA%\\RGB BLEDOM\\config.json — no external files are created next to the executable or on your Desktop.",
    ),
    ("settings.clearBtn", "Clear Config"),
    (
        "settings.clearConfirmText",
        "Reset all saved settings (color, presets, favorite effects, calibration, theme, and language) back to defaults?",
    ),
    ("settings.clearConfirmCancel", "Cancel"),
    ("settings.clearConfirmYes", "Reset Everything"),
    ("settings.versionTag", "RGB BLEDOM v{version}"),
    (
        "toast.connectedUnsupported",
        "Connected to {name}, but no control characteristic was found",
    ),
    ("toast.connected", "Connected to {name} ({profile})"),
    ("toast.disconnectedUnexpected", "Connection to “{name}” was lost"),
    ("toast.disconnected", "Disconnected from “{name}”"),
    ("toast.reconnectFailed", "Reconnect failed: {err}"),
    ("toast.invalidHex", "Enter a valid HEX color (e.g. {example})"),
    ("toast.hexCopied", "Color {hex} copied"),
    ("toast.hexCurrent", "Current color: {hex}"),
    ("toast.presetUpdated", "Preset “{name}” updated to {hex}"),
    ("toast.presetsReset", "Presets reset to defaults"),
    ("toast.colorsSwapped", "Color 1 and Color 2 swapped"),
    ("toast.favSaved", "Effect “{name}” saved to favorites"),
    (
        "toast.favLoaded",
        "Loaded “{name}” — adjust settings if needed and press Start",
    ),
    ("toast.favUpdated", "Effect “{name}” updated with current settings"),
    ("toast.favDeleted", "Effect “{name}” removed from favorites"),
    ("toast.channelOrder", "Channel order set to: {order}"),
    ("toast.timerCancelled", "Sleep timer cancelled"),
    ("toast.timerInvalid", "Enter a timer duration between 1 and 720 minutes"),
    ("toast.timerExpired", "Sleep timer finished — LED strip turned off"),
    ("toast.timerStarted", "Sleep timer set for {mins} min"),
    ("toast.configCleared", "Configuration cleared and reset to defaults"),
];

/// Looks up a translation string by `key` for `lang`, falling back to English, then the key itself.
pub fn tr(lang: Language, key: &str) -> &'static str {
    let table = match lang {
        Language::Ru => RU_ENTRIES,
        Language::En => EN_ENTRIES,
    };
    if let Some((_, val)) = table.iter().find(|(k, _)| *k == key) {
        return val;
    }
    if let Some((_, val)) = EN_ENTRIES.iter().find(|(k, _)| *k == key) {
        return val;
    }
    ""
}

/// Formats a localized template string by substituting `{name}` placeholders.
pub fn tr_fmt(lang: Language, key: &str, params: &[(&str, &str)]) -> String {
    let mut out = tr(lang, key).to_string();
    for (name, value) in params {
        let token = format!("{{{name}}}");
        out = out.replace(&token, value);
    }
    out
}

/// Returns the localized preset label for built-in presets, or the custom preset's stored name.
pub fn preset_display_name(lang: Language, id: &str, stored_name: &str) -> String {
    let key = format!("preset.{id}");
    let looked = tr(lang, &key);
    if !looked.is_empty() {
        looked.to_string()
    } else {
        stored_name.to_string()
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, BTreeSet};

    use super::*;

    fn extract_placeholders(template: &str) -> BTreeSet<String> {
        let mut set = BTreeSet::new();
        let bytes = template.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'{'
                && let Some(end) = template[i + 1..].find('}')
            {
                let name = &template[i + 1..i + 1 + end];
                if !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    set.insert(name.to_string());
                }
                i += end + 2;
                continue;
            }
            i += 1;
        }
        set
    }

    #[test]
    fn ru_and_en_dictionaries_have_identical_keys_and_placeholders() {
        let mut ru_map = BTreeMap::new();
        for (k, v) in RU_ENTRIES {
            assert!(!v.trim().is_empty(), "Empty RU value for key {k}");
            assert!(ru_map.insert(*k, *v).is_none(), "Duplicate RU key {k}");
        }

        let mut en_map = BTreeMap::new();
        for (k, v) in EN_ENTRIES {
            assert!(!v.trim().is_empty(), "Empty EN value for key {k}");
            assert!(en_map.insert(*k, *v).is_none(), "Duplicate EN key {k}");
        }

        let ru_keys: BTreeSet<&str> = ru_map.keys().copied().collect();
        let en_keys: BTreeSet<&str> = en_map.keys().copied().collect();
        assert_eq!(ru_keys, en_keys, "RU and EN key sets diverged");

        for key in ru_keys {
            let ru_ph = extract_placeholders(ru_map[key]);
            let en_ph = extract_placeholders(en_map[key]);
            assert_eq!(
                ru_ph, en_ph,
                "Placeholder mismatch for key '{key}': RU={ru_ph:?} vs EN={en_ph:?}"
            );
        }
    }

    #[test]
    fn locale_detection_and_formatting() {
        assert_eq!(
            detect_system_language_from_list(&["ru-RU".into(), "en-US".into()]),
            Language::Ru
        );
        assert_eq!(
            detect_system_language_from_list(&["ru_RU.UTF-8".into()]),
            Language::Ru
        );
        assert_eq!(
            detect_system_language_from_list(&["en-GB".into(), "ru-RU".into()]),
            Language::En
        );
        assert_eq!(
            detect_system_language_from_list(&["de-DE".into(), "fr-FR".into()]),
            Language::En
        );

        let formatted = tr_fmt(
            Language::Ru,
            "strip.static",
            &[("hex", "#FF9E2C"), ("brightness", "85")],
        );
        assert_eq!(formatted, "Статический цвет #FF9E2C · Яркость 85%");
    }
}

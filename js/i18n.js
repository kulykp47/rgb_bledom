/**
 * Internationalization (i18n) Layer — Russian / English / System Default
 *
 * Works in the Electron desktop app, via file:// (<script defer>), and over HTTP/HTTPS.
 * Exposes API on globalThis.RgbBledom.i18n
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});

  const LANGUAGE_MODES = ['system', 'ru', 'en'];
  const SUPPORTED_LANGUAGES = ['ru', 'en'];

  const DICTIONARIES = {
    ru: {
      'doc.title': 'RGB BLEDOM — Bluetooth пульт для LED-ленты',
      'doc.description':
        'Портативное приложение и веб-пульт для управления Bluetooth RGB LED-лентами (LEDBLE, Triones, ELK-BLEDOM, MELK).',

      'brand.subtitle': 'Bluetooth LED-контроллер',

      'header.status.connected': 'Подключено',
      'header.status.connecting': 'Подключение...',
      'header.status.disconnected': 'Отключено',
      'header.meta.disconnected': 'Подключите Bluetooth-ленту',
      'header.meta.connecting': 'Поиск сервисов GATT',
      'header.btn.connect': 'Подключить',
      'header.btn.allBle': 'Все BLE',
      'header.btn.allBleTitle': 'Показать все ближайшие BLE-устройства без фильтра по имени',
      'header.btn.disconnect': 'Отключить',
      'header.btn.settings': 'Настройки',
      'header.btn.settingsTitle': 'Открыть настройки приложения',

      'compat.defaultTitle': 'Web Bluetooth недоступен',
      'compat.insecureTitle':
        'Требуется защищённый контекст (HTTPS, localhost или локальный файл в Chrome/Edge)',
      'compat.insecureMessage':
        'Web Bluetooth API заблокирован на незащищённом HTTP. Используйте портативное приложение для Windows или откройте index.html локально в Google Chrome / Microsoft Edge.',
      'compat.unsupportedTitle': 'Среда не поддерживает Web Bluetooth API',
      'compat.unsupportedMessage':
        'Safari, Firefox и браузеры на iOS не поддерживают Web Bluetooth. Используйте портативное приложение для Windows или Google Chrome, Microsoft Edge, Opera, Brave.',

      'reconnect.title': 'Соединение потеряно',
      'reconnect.bodyPrefix': 'Контроллер ',
      'reconnect.bodySuffix':
        ' отключился. Вы можете быстро восстановить связь без повторного поиска.',
      'reconnect.btnReconnect': 'Переподключить',
      'reconnect.btnDismiss': 'Скрыть',
      'reconnect.btnDismissAria': 'Скрыть уведомление',

      'unsupported.title': 'Несовместимый BLE-контроллер',
      'unsupported.body':
        'На выбранном устройстве не найдена характеристика для управления светодиодной лентой. Убедитесь, что выбрана именно RGB-лента (LEDBLE, Triones, ELK-BLEDOM, MELK).',

      'strip.ariaLabel': 'Индикатор состояния светодиодной ленты',
      'strip.title': 'Индикатор состояния ленты',
      'strip.off': 'Лента выключена',
      'strip.static': 'Статический цвет {hex} · Яркость {brightness}%',
      'strip.loop': 'Цикл {hex1} ({b1}%) ⇄ {hex2} ({b2}%) · {liveHex} ({liveBrightness}%)',

      'light.title': 'Управление светом',
      'light.subtitle': 'Цвет, яркость и быстрые пресеты',
      'light.powerOn': 'Включено',
      'light.powerOff': 'Выключено',
      'light.powerAria': 'Включить или выключить светодиодную ленту',
      'light.wheelAria': 'Цветовой круг выбора RGB-цвета',
      'light.hexLabel': 'HEX-код цвета',
      'light.copyHexTitle': 'Копировать HEX',
      'light.copyHexAria': 'Копировать HEX-код',
      'light.brightness': 'Яркость',
      'light.presets': 'Быстрые пресеты',
      'light.presetsAria': 'Быстрые пресеты цветов',
      'light.presetEdit': 'Перезаписать',
      'light.presetDone': 'Готово',
      'light.presetReset': 'Сбросить',
      'light.presetResetTitle': 'Вернуть 8 стандартных цветов',
      'light.presetEditHint':
        'Нажмите на любой пресет ниже, чтобы сохранить в него текущий выбранный цвет.',
      'light.presetSaveBadge': 'Записать',
      'light.presetOverwriteTitle': 'Перезаписать пресет «{name}» текущим цветом',

      'preset.warm-white': 'Тёплый белый',
      'preset.cool-white': 'Холодный белый',
      'preset.red': 'Красный',
      'preset.orange': 'Оранжевый',
      'preset.green': 'Зелёный',
      'preset.cyan': 'Голубой',
      'preset.blue': 'Синий',
      'preset.violet': 'Фиолетовый',

      'effects.title': 'Динамические эффекты',
      'effects.subtitle': 'Плавный цикл Цвет 1 ⇄ Цвет 2 с переходом яркости',
      'effects.swapTitle': 'Поменять первый и второй цвет местами',
      'effects.swapAria': 'Поменять цвета местами',
      'effects.start': 'Запустить',
      'effects.stop': 'Остановить',
      'effects.stopped': 'Остановлен',
      'effects.pausedOff': 'Пауза (питание выкл)',
      'effects.dir1to2': 'Цвет 1 → Цвет 2',
      'effects.dir2to1': 'Цвет 2 → Цвет 1',
      'effects.liveReadout': '{hex} · Яркость {brightness}%',
      'effects.color1': 'Цвет 1',
      'effects.color2': 'Цвет 2',
      'effects.fromWheel': 'С круга',
      'effects.fromWheelTitle': 'Взять текущий цвет и яркость с цветового круга',
      'effects.pickColor1Title': 'Выбрать первый цвет',
      'effects.pickColor2Title': 'Выбрать второй цвет',
      'effects.hex1Label': 'HEX первого цвета',
      'effects.hex2Label': 'HEX второго цвета',
      'effects.brightness1': 'Яркость 1',
      'effects.brightness2': 'Яркость 2',
      'effects.speed': 'Скорость перехода',
      'effects.speedValue': '{speed}% · {sec} сек',
      'effects.favorites': 'Избранные эффекты',
      'effects.favoritesAria': 'Избранные пользовательские эффекты',
      'effects.addFavorite': '★ В избранное',
      'effects.addFavoriteTitle':
        'Сохранить текущие два цвета, яркости и скорость в избранное',
      'effects.favNameLabel': 'Название избранного эффекта',
      'effects.favNamePlaceholder': 'Название эффекта (напр.: Закат, Ночник, Неон)',
      'effects.save': 'Сохранить',
      'effects.cancel': 'Отмена',
      'effects.favDefaultName': 'Эффект #{index}',
      'effects.favEmpty':
        'Нажмите «★ В избранное», чтобы сохранить текущую пару цветов, яркости и скорость.',
      'effects.favLoadTitle': 'Загрузить настройки «{name}» в редактор без запуска',
      'effects.favUpdateTitle': 'Перезаписать «{name}» текущими настройками',
      'effects.favUpdateAria': 'Перезаписать {name}',
      'effects.favDeleteTitle': 'Удалить «{name}» из избранного',
      'effects.favDeleteAria': 'Удалить {name}',

      'calibration.title': 'Калибровка RGB',
      'calibration.subtitle': 'Порядок цветовых каналов ленты',
      'calibration.groupAria': 'Выбор порядка каналов RGB',
      'calibration.note':
        'Если при выборе красного лента светится зелёным или синим — переключите порядок каналов (настройка сохраняется автоматически).',

      'timer.title': 'Таймер сна',
      'timer.subtitle': 'Автоматическое выключение ленты',
      'timer.min15': '15 мин',
      'timer.min30': '30 мин',
      'timer.min60': '60 мин',
      'timer.customLabel': 'Произвольное время в минутах',
      'timer.customPlaceholder': 'Мин (1–720)',
      'timer.start': 'Запустить',
      'timer.remaining': 'До выключения',
      'timer.cancel': 'Отменить',

      'blePicker.title': 'Поиск Bluetooth-устройств',
      'blePicker.subtitle': 'Выберите LED-ленту для подключения',
      'blePicker.connectingTo': 'Подключение к «{name}»...',
      'blePicker.closeAria': 'Закрыть поиск устройств',
      'blePicker.filterAria': 'Фильтр устройств Bluetooth',
      'blePicker.tabQuick': 'LED-ленты',
      'blePicker.tabAll': 'Все BLE',
      'blePicker.footerHint': 'Список обновляется автоматически',
      'blePicker.cancel': 'Отмена',
      'blePicker.emptyScanning':
        'Поиск ближайших Bluetooth-устройств... Убедитесь, что питание ленты включено, а Bluetooth на ПК активен.',
      'blePicker.emptyHidden':
        'LED-контроллеры пока не найдены, но рядом обнаружено {count} др. BLE-устройств. Нажмите «Все BLE» выше, чтобы увидеть полный список.',
      'blePicker.unnamed': 'Безымянное BLE-устройство',
      'blePicker.select': 'Выбрать',

      'blePairing.title': 'Сопряжение Bluetooth',
      'blePairing.defaultMessage': 'Подтвердите подключение устройства',
      'blePairing.providePin': 'Введите PIN-код для сопряжения с {target}:',
      'blePairing.confirmPin': 'Совпадает ли код {pin} на устройстве {target}?',
      'blePairing.confirm': 'Подтвердить сопряжение с устройством {target}?',
      'blePairing.fallbackTarget': 'Bluetooth-устройство',
      'blePairing.pinPlaceholder': 'Введите PIN-код',
      'blePairing.cancel': 'Отмена',
      'blePairing.confirmBtn': 'Подтвердить',

      'ble.unknownDevice': 'Неизвестное устройство',
      'ble.unsupportedController': 'Несовместимый контроллер',
      'ble.unsupportedShort': 'Несовместимо',
      'ble.errNoDevice': 'Устройство Bluetooth не выбрано',
      'ble.errNoReconnect': 'Нет сохранённого устройства для переподключения',
      'ble.errNoWriteChar':
        'Устройство не поддерживает управление (нет характеристики для записи).',
      'ble.errConnectFailed': 'Ошибка подключения Bluetooth',

      'settings.title': 'Настройки',
      'settings.subtitle': 'Оформление, язык и конфигурация приложения',
      'settings.closeAria': 'Закрыть настройки',
      'settings.close': 'Закрыть',
      'settings.themeLabel': 'Тема оформления',
      'settings.themeGroupAria': 'Выбор темы оформления',
      'settings.themeSystem': 'Системная',
      'settings.themeLight': 'Светлая',
      'settings.themeDark': 'Тёмная',
      'settings.themeHintSystemDark': 'Автоматически по теме системы (сейчас: тёмная)',
      'settings.themeHintSystemLight': 'Автоматически по теме системы (сейчас: светлая)',
      'settings.themeHintLight': 'Всегда использовать светлое оформление',
      'settings.themeHintDark': 'Всегда использовать тёмное оформление',
      'settings.langLabel': 'Язык интерфейса',
      'settings.langGroupAria': 'Выбор языка интерфейса',
      'settings.langSystem': 'Системный',
      'settings.langRu': 'Русский',
      'settings.langEn': 'English',
      'settings.langHintSystemRu': 'Автоматически по языку системы (сейчас: Русский)',
      'settings.langHintSystemEn': 'Автоматически по языку системы (сейчас: English)',
      'settings.langHintRu': 'Интерфейс отображается на русском языке',
      'settings.langHintEn': 'Интерфейс отображается на английском языке',
      'settings.autoReconnectLabel': 'Автопереподключение Bluetooth',
      'settings.autoReconnectDesc':
        'Автоматически восстанавливать связь при неожиданном обрыве соединения',
      'settings.configLabel': 'Конфигурация приложения',
      'settings.configDescDesktop':
        'Конфигурация хранится внутри приложения — файлы рядом с программой и на рабочем столе не создаются.',
      'settings.configDescWeb': 'Конфигурация хранится локально во внутреннем хранилище браузера.',
      'settings.clearBtn': 'Очистить конфиг',
      'settings.clearConfirmText':
        'Сбросить все сохранённые настройки (цвет, пресеты, избранные эффекты, калибровку, тему и язык) к значениям по умолчанию?',
      'settings.clearConfirmCancel': 'Отмена',
      'settings.clearConfirmYes': 'Сбросить всё',
      'settings.versionTag': 'RGB BLEDOM v{version}',

      'toast.connectedUnsupported':
        'Подключено к {name}, но характеристика управления не найдена',
      'toast.connected': 'Подключено к {name} ({profile})',
      'toast.disconnectedUnexpected': 'Соединение с «{name}» прервано',
      'toast.disconnected': 'Отключено от «{name}»',
      'toast.reconnectFailed': 'Не удалось переподключиться: {err}',
      'toast.invalidHex': 'Введите корректный HEX-цвет (например {example})',
      'toast.hexCopied': 'Цвет {hex} скопирован',
      'toast.hexCurrent': 'Текущий цвет: {hex}',
      'toast.presetUpdated': 'Пресет «{name}» обновлён на {hex}',
      'toast.presetsReset': 'Пресеты сброшены к значениям по умолчанию',
      'toast.colorsSwapped': 'Цвет 1 и Цвет 2 поменяны местами',
      'toast.favSaved': 'Эффект «{name}» сохранён в избранное',
      'toast.favLoaded':
        'Настройки «{name}» загружены — можно отрегулировать и нажать «Запустить»',
      'toast.favUpdated': 'Эффект «{name}» обновлён текущими настройками',
      'toast.favDeleted': 'Эффект «{name}» удалён из избранного',
      'toast.channelOrder': 'Порядок каналов установлен: {order}',
      'toast.timerCancelled': 'Таймер автовыключения отменён',
      'toast.timerInvalid': 'Укажите время таймера от 1 до 720 минут',
      'toast.timerExpired': 'Таймер истёк — светодиодная лента выключена',
      'toast.timerStarted': 'Таймер автовыключения установлен на {mins} мин',
      'toast.configCleared': 'Конфигурация очищена и сброшена по умолчанию',
    },

    en: {
      'doc.title': 'RGB BLEDOM — Bluetooth LED Strip Controller',
      'doc.description':
        'Portable desktop app and web controller for Bluetooth RGB LED strips (LEDBLE, Triones, ELK-BLEDOM, MELK).',

      'brand.subtitle': 'Bluetooth LED Controller',

      'header.status.connected': 'Connected',
      'header.status.connecting': 'Connecting...',
      'header.status.disconnected': 'Disconnected',
      'header.meta.disconnected': 'Connect a Bluetooth LED strip',
      'header.meta.connecting': 'Discovering GATT services',
      'header.btn.connect': 'Connect',
      'header.btn.allBle': 'All BLE',
      'header.btn.allBleTitle': 'Show all nearby BLE devices without name filtering',
      'header.btn.disconnect': 'Disconnect',
      'header.btn.settings': 'Settings',
      'header.btn.settingsTitle': 'Open application settings',

      'compat.defaultTitle': 'Web Bluetooth Unavailable',
      'compat.insecureTitle':
        'Secure context required (HTTPS, localhost, or local file in Chrome/Edge)',
      'compat.insecureMessage':
        'Web Bluetooth API is blocked on insecure HTTP. Use the portable Windows app or open index.html locally in Google Chrome / Microsoft Edge.',
      'compat.unsupportedTitle': 'Web Bluetooth API is not supported',
      'compat.unsupportedMessage':
        'Safari, Firefox, and iOS browsers do not support Web Bluetooth. Use the portable Windows app or Google Chrome, Microsoft Edge, Opera, or Brave.',

      'reconnect.title': 'Connection lost',
      'reconnect.bodyPrefix': 'Controller ',
      'reconnect.bodySuffix':
        ' disconnected. You can quickly restore the connection without scanning again.',
      'reconnect.btnReconnect': 'Reconnect',
      'reconnect.btnDismiss': 'Dismiss',
      'reconnect.btnDismissAria': 'Dismiss notification',

      'unsupported.title': 'Incompatible BLE Controller',
      'unsupported.body':
        'No writable LED control characteristic was found on the selected device. Make sure you chose an RGB LED strip (LEDBLE, Triones, ELK-BLEDOM, MELK).',

      'strip.ariaLabel': 'LED strip status indicator',
      'strip.title': 'LED Strip Status',
      'strip.off': 'Strip is off',
      'strip.static': 'Static color {hex} · Brightness {brightness}%',
      'strip.loop': 'Loop {hex1} ({b1}%) ⇄ {hex2} ({b2}%) · {liveHex} ({liveBrightness}%)',

      'light.title': 'Light Control',
      'light.subtitle': 'Color, brightness, and quick presets',
      'light.powerOn': 'On',
      'light.powerOff': 'Off',
      'light.powerAria': 'Toggle LED strip power',
      'light.wheelAria': 'RGB color wheel',
      'light.hexLabel': 'HEX color code',
      'light.copyHexTitle': 'Copy HEX',
      'light.copyHexAria': 'Copy HEX code',
      'light.brightness': 'Brightness',
      'light.presets': 'Quick Presets',
      'light.presetsAria': 'Quick color presets',
      'light.presetEdit': 'Overwrite',
      'light.presetDone': 'Done',
      'light.presetReset': 'Reset',
      'light.presetResetTitle': 'Restore 8 default colors',
      'light.presetEditHint':
        'Click any preset below to save the currently selected color into it.',
      'light.presetSaveBadge': 'Save',
      'light.presetOverwriteTitle': 'Overwrite “{name}” preset with current color',

      'preset.warm-white': 'Warm White',
      'preset.cool-white': 'Cool White',
      'preset.red': 'Red',
      'preset.orange': 'Orange',
      'preset.green': 'Green',
      'preset.cyan': 'Cyan',
      'preset.blue': 'Blue',
      'preset.violet': 'Violet',

      'effects.title': 'Dynamic Effects',
      'effects.subtitle': 'Smooth Color 1 ⇄ Color 2 loop with brightness transition',
      'effects.swapTitle': 'Swap Color 1 and Color 2',
      'effects.swapAria': 'Swap colors',
      'effects.start': 'Start',
      'effects.stop': 'Stop',
      'effects.stopped': 'Stopped',
      'effects.pausedOff': 'Paused (power off)',
      'effects.dir1to2': 'Color 1 → Color 2',
      'effects.dir2to1': 'Color 2 → Color 1',
      'effects.liveReadout': '{hex} · Brightness {brightness}%',
      'effects.color1': 'Color 1',
      'effects.color2': 'Color 2',
      'effects.fromWheel': 'From Wheel',
      'effects.fromWheelTitle': 'Copy current color and brightness from the color wheel',
      'effects.pickColor1Title': 'Pick first color',
      'effects.pickColor2Title': 'Pick second color',
      'effects.hex1Label': 'Color 1 HEX',
      'effects.hex2Label': 'Color 2 HEX',
      'effects.brightness1': 'Brightness 1',
      'effects.brightness2': 'Brightness 2',
      'effects.speed': 'Transition Speed',
      'effects.speedValue': '{speed}% · {sec} s',
      'effects.favorites': 'Favorite Effects',
      'effects.favoritesAria': 'Saved favorite effects',
      'effects.addFavorite': '★ Save Favorite',
      'effects.addFavoriteTitle':
        'Save current colors, brightness levels, and speed to favorites',
      'effects.favNameLabel': 'Favorite effect name',
      'effects.favNamePlaceholder': 'Effect name (e.g., Sunset, Nightlight, Neon)',
      'effects.save': 'Save',
      'effects.cancel': 'Cancel',
      'effects.favDefaultName': 'Effect #{index}',
      'effects.favEmpty':
        'Click “★ Save Favorite” to save the current color pair, brightness levels, and speed.',
      'effects.favLoadTitle': 'Load “{name}” into the editor without starting',
      'effects.favUpdateTitle': 'Overwrite “{name}” with current settings',
      'effects.favUpdateAria': 'Overwrite {name}',
      'effects.favDeleteTitle': 'Remove “{name}” from favorites',
      'effects.favDeleteAria': 'Remove {name}',

      'calibration.title': 'RGB Calibration',
      'calibration.subtitle': 'LED strip color channel order',
      'calibration.groupAria': 'Select RGB channel order',
      'calibration.note':
        'If selecting red lights up green or blue, switch the channel order (saved automatically).',

      'timer.title': 'Sleep Timer',
      'timer.subtitle': 'Automatic strip shut-off',
      'timer.min15': '15 min',
      'timer.min30': '30 min',
      'timer.min60': '60 min',
      'timer.customLabel': 'Custom duration in minutes',
      'timer.customPlaceholder': 'Min (1–720)',
      'timer.start': 'Start',
      'timer.remaining': 'Time remaining',
      'timer.cancel': 'Cancel',

      'blePicker.title': 'Bluetooth Device Scan',
      'blePicker.subtitle': 'Select an LED strip to connect',
      'blePicker.connectingTo': 'Connecting to “{name}”...',
      'blePicker.closeAria': 'Close device scan',
      'blePicker.filterAria': 'Bluetooth device filter',
      'blePicker.tabQuick': 'LED Strips',
      'blePicker.tabAll': 'All BLE',
      'blePicker.footerHint': 'List updates automatically',
      'blePicker.cancel': 'Cancel',
      'blePicker.emptyScanning':
        'Scanning for nearby Bluetooth devices... Make sure the strip is powered on and Bluetooth is enabled on your PC.',
      'blePicker.emptyHidden':
        'No LED controllers found yet, but {count} other BLE devices are nearby. Click “All BLE” above to view the full list.',
      'blePicker.unnamed': 'Unnamed BLE Device',
      'blePicker.select': 'Select',

      'blePairing.title': 'Bluetooth Pairing',
      'blePairing.defaultMessage': 'Confirm device connection',
      'blePairing.providePin': 'Enter PIN code to pair with {target}:',
      'blePairing.confirmPin': 'Does the code {pin} match on {target}?',
      'blePairing.confirm': 'Confirm pairing with {target}?',
      'blePairing.fallbackTarget': 'Bluetooth device',
      'blePairing.pinPlaceholder': 'Enter PIN code',
      'blePairing.cancel': 'Cancel',
      'blePairing.confirmBtn': 'Confirm',

      'ble.unknownDevice': 'Unknown device',
      'ble.unsupportedController': 'Incompatible controller',
      'ble.unsupportedShort': 'Incompatible',
      'ble.errNoDevice': 'No Bluetooth device selected',
      'ble.errNoReconnect': 'No previous device to reconnect',
      'ble.errNoWriteChar':
        'Device does not support control (no writable characteristic found).',
      'ble.errConnectFailed': 'Bluetooth connection failed',

      'settings.title': 'Settings',
      'settings.subtitle': 'Appearance, language, and app configuration',
      'settings.closeAria': 'Close settings',
      'settings.close': 'Close',
      'settings.themeLabel': 'Theme',
      'settings.themeGroupAria': 'Select color theme',
      'settings.themeSystem': 'System',
      'settings.themeLight': 'Light',
      'settings.themeDark': 'Dark',
      'settings.themeHintSystemDark': 'Follows system appearance (currently: dark)',
      'settings.themeHintSystemLight': 'Follows system appearance (currently: light)',
      'settings.themeHintLight': 'Always use light appearance',
      'settings.themeHintDark': 'Always use dark appearance',
      'settings.langLabel': 'Language',
      'settings.langGroupAria': 'Select interface language',
      'settings.langSystem': 'System',
      'settings.langRu': 'Русский',
      'settings.langEn': 'English',
      'settings.langHintSystemRu': 'Follows system language (currently: Russian)',
      'settings.langHintSystemEn': 'Follows system language (currently: English)',
      'settings.langHintRu': 'Interface is displayed in Russian',
      'settings.langHintEn': 'Interface is displayed in English',
      'settings.autoReconnectLabel': 'Bluetooth Auto-Reconnect',
      'settings.autoReconnectDesc':
        'Automatically try to reconnect if the connection drops unexpectedly',
      'settings.configLabel': 'Application Config',
      'settings.configDescDesktop':
        'Configuration is stored internally inside the app — no external files are created next to the executable or on your Desktop.',
      'settings.configDescWeb':
        'Configuration is stored locally in internal browser storage.',
      'settings.clearBtn': 'Clear Config',
      'settings.clearConfirmText':
        'Reset all saved settings (color, presets, favorite effects, calibration, theme, and language) back to defaults?',
      'settings.clearConfirmCancel': 'Cancel',
      'settings.clearConfirmYes': 'Reset Everything',
      'settings.versionTag': 'RGB BLEDOM v{version}',

      'toast.connectedUnsupported':
        'Connected to {name}, but no control characteristic was found',
      'toast.connected': 'Connected to {name} ({profile})',
      'toast.disconnectedUnexpected': 'Connection to “{name}” was lost',
      'toast.disconnected': 'Disconnected from “{name}”',
      'toast.reconnectFailed': 'Reconnect failed: {err}',
      'toast.invalidHex': 'Enter a valid HEX color (e.g. {example})',
      'toast.hexCopied': 'Color {hex} copied',
      'toast.hexCurrent': 'Current color: {hex}',
      'toast.presetUpdated': 'Preset “{name}” updated to {hex}',
      'toast.presetsReset': 'Presets reset to defaults',
      'toast.colorsSwapped': 'Color 1 and Color 2 swapped',
      'toast.favSaved': 'Effect “{name}” saved to favorites',
      'toast.favLoaded':
        'Loaded “{name}” — adjust settings if needed and press Start',
      'toast.favUpdated': 'Effect “{name}” updated with current settings',
      'toast.favDeleted': 'Effect “{name}” removed from favorites',
      'toast.channelOrder': 'Channel order set to: {order}',
      'toast.timerCancelled': 'Sleep timer cancelled',
      'toast.timerInvalid': 'Enter a timer duration between 1 and 720 minutes',
      'toast.timerExpired': 'Sleep timer finished — LED strip turned off',
      'toast.timerStarted': 'Sleep timer set for {mins} min',
      'toast.configCleared': 'Configuration cleared and reset to defaults',
    },
  };

  let currentMode = 'system';
  let currentResolved = 'en';

  function sanitizeLanguageMode(mode) {
    return LANGUAGE_MODES.includes(mode) ? mode : 'system';
  }

  function collectSystemLanguages(explicitList) {
    if (Array.isArray(explicitList)) {
      return [...explicitList];
    }

    if (root.electronAPI && typeof root.electronAPI.getSystemLanguages === 'function') {
      try {
        const fromDesktop = root.electronAPI.getSystemLanguages();
        if (Array.isArray(fromDesktop) && fromDesktop.length > 0) {
          return [...fromDesktop];
        }
      } catch {
        // ignore
      }
    }

    const list = [];
    if (typeof navigator !== 'undefined') {
      if (Array.isArray(navigator.languages)) {
        list.push(...navigator.languages);
      }
      if (navigator.language) {
        list.push(navigator.language);
      }
    }
    return list;
  }

  function detectSystemLanguage(explicitList) {
    const candidates = collectSystemLanguages(explicitList);
    for (const raw of candidates) {
      const norm = String(raw || '').trim().toLowerCase();
      if (!norm) continue;
      if (norm === 'ru' || norm.startsWith('ru-')) return 'ru';
      if (norm === 'en' || norm.startsWith('en-')) return 'en';
    }
    return 'en';
  }

  function resolveLanguage(mode, explicitList) {
    const safeMode = sanitizeLanguageMode(mode);
    if (safeMode === 'system') {
      return detectSystemLanguage(explicitList);
    }
    return SUPPORTED_LANGUAGES.includes(safeMode) ? safeMode : 'en';
  }

  function setLanguageMode(mode, explicitList) {
    currentMode = sanitizeLanguageMode(mode);
    currentResolved = resolveLanguage(currentMode, explicitList);
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = currentResolved;
    }
    return currentResolved;
  }

  function getLanguageMode() {
    return currentMode;
  }

  function getResolvedLanguage() {
    return currentResolved;
  }

  function t(key, params) {
    const dict = DICTIONARIES[currentResolved] || DICTIONARIES.en;
    let template = Object.prototype.hasOwnProperty.call(dict, key)
      ? dict[key]
      : Object.prototype.hasOwnProperty.call(DICTIONARIES.en, key)
        ? DICTIONARIES.en[key]
        : key;

    if (params && typeof params === 'object') {
      template = String(template).replace(/\{(\w+)\}/g, (match, name) => {
        return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match;
      });
    }
    return template;
  }

  function applyTranslations(container = typeof document !== 'undefined' ? document : null) {
    if (!container) return;

    if (container === document) {
      document.title = t('doc.title');
      const descMeta = document.querySelector('meta[name="description"]');
      if (descMeta) {
        descMeta.setAttribute('content', t('doc.description'));
      }
    }

    container.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });

    container.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', t(key));
    });

    container.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
      const key = el.getAttribute('data-i18n-aria-label');
      if (key) el.setAttribute('aria-label', t(key));
    });

    container.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key));
    });
  }

  // Initialize immediately from system language so early modules have valid translations
  setLanguageMode('system');

  ns.i18n = {
    LANGUAGE_MODES,
    SUPPORTED_LANGUAGES,
    DICTIONARIES,
    sanitizeLanguageMode,
    detectSystemLanguage,
    resolveLanguage,
    setLanguageMode,
    getLanguageMode,
    getResolvedLanguage,
    t,
    applyTranslations,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

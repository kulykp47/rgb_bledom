/**
 * Main Application Entry Point
 * Works in the Electron Windows desktop app, via file:// (<script defer>), and over HTTP/HTTPS.
 *
 * Coordinates state, internal app/localStorage persistence, theme & language settings,
 * BLE controller, ColorWheel, LED Strip indicator, Presets, Two-Color Ping-Pong Dynamic Effect
 * (with per-color brightness interpolation), Calibration, Sleep Timer & Desktop BLE Picker.
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});
  const i18n = ns.i18n;
  const t = (key, params) => i18n.t(key, params);

  const {
    QUICK_SCAN_NAME_PREFIXES,
    CHANNEL_ORDERS,
    PROFILES,
    buildPowerPacket,
    buildColorPacket,
    buildScaledColorPacket,
    buildBrightnessPacket,
    scaleRgbByBrightness,
  } = ns.protocols;

  const { BleLedController, checkWebBluetoothSupport } = ns.ble;

  const {
    DEFAULT_PRESETS,
    getPresetDisplayName,
    ColorWheel,
    LedStripVisualizer,
    rgbToHex,
    hexToRgb,
    lerpRgb,
    computeContrastAccentRgb,
    renderPresets,
    renderFavoriteEffects,
    renderBleDeviceList,
    showToast,
    formatCountdown,
  } = ns.ui;

  const desktopApi = root.electronAPI || null;
  const STORAGE_KEY = 'rgb_bledom_settings_v1';
  const APP_VERSION_FALLBACK = '1.7.0';
  const THEME_MODES = ['system', 'light', 'dark'];
  const EFFECT_BLE_INTERVAL_MS = 80; // ~12.5 FPS atomic BLE updates (smooth & buffer-safe)

  /* ------------------------------------------------------------------------ */
  /* State & Persistence                                                      */
  /* ------------------------------------------------------------------------ */

  function sanitizeThemeMode(value) {
    return THEME_MODES.includes(value) ? value : 'system';
  }

  function createDefaultState() {
    return {
      rgb: { r: 255, g: 158, b: 44 },
      brightness: 85,
      speed: 55,
      channelOrder: 'RGB',
      effectColor1: { r: 255, g: 106, b: 0, brightness: 100 },
      effectColor2: { r: 0, g: 200, b: 255, brightness: 35 },
      favoriteEffects: [],
      presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
      theme: 'system',
      language: 'system',
      autoReconnect: true,
    };
  }

  function sanitizeEffectSlot(raw, fallback) {
    if (!raw || typeof raw !== 'object') return { ...fallback };
    return {
      r: Number.isFinite(raw.r) ? Math.max(0, Math.min(255, Math.round(raw.r))) : fallback.r,
      g: Number.isFinite(raw.g) ? Math.max(0, Math.min(255, Math.round(raw.g))) : fallback.g,
      b: Number.isFinite(raw.b) ? Math.max(0, Math.min(255, Math.round(raw.b))) : fallback.b,
      brightness: Number.isFinite(raw.brightness)
        ? Math.max(1, Math.min(100, Math.round(raw.brightness)))
        : fallback.brightness,
    };
  }

  function sanitizeFavoriteEffects(rawList, fallbackC1, fallbackC2) {
    if (!Array.isArray(rawList)) return [];
    const list = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 36) : '';
      if (!name) continue;
      list.push({
        id:
          typeof item.id === 'string' && item.id
            ? item.id
            : `fx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name,
        color1: sanitizeEffectSlot(item.color1, fallbackC1),
        color2: sanitizeEffectSlot(item.color2, fallbackC2),
        speed: Number.isFinite(item.speed) ? Math.max(1, Math.min(100, Math.round(item.speed))) : 55,
      });
    }
    return list;
  }

  function readPersistedObject() {
    if (desktopApi && typeof desktopApi.loadSettings === 'function') {
      try {
        const fromDisk = desktopApi.loadSettings();
        if (fromDisk && typeof fromDisk === 'object') {
          return fromDisk;
        }
      } catch {
        // Fall back to localStorage
      }
    }
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function loadSavedState() {
    const fallback = createDefaultState();

    try {
      const parsed = readPersistedObject();
      if (!parsed) return fallback;

      const rgb =
        parsed.rgb &&
        Number.isFinite(parsed.rgb.r) &&
        Number.isFinite(parsed.rgb.g) &&
        Number.isFinite(parsed.rgb.b)
          ? {
              r: Math.max(0, Math.min(255, Math.round(parsed.rgb.r))),
              g: Math.max(0, Math.min(255, Math.round(parsed.rgb.g))),
              b: Math.max(0, Math.min(255, Math.round(parsed.rgb.b))),
            }
          : fallback.rgb;

      const presets =
        Array.isArray(parsed.presets) && parsed.presets.length === 8
          ? parsed.presets.map((p, i) => ({
              id: p?.id || DEFAULT_PRESETS[i].id,
              name: typeof p?.name === 'string' && p.name.trim() ? p.name : DEFAULT_PRESETS[i].name,
              r: Number.isFinite(p?.r) ? Math.max(0, Math.min(255, Math.round(p.r))) : DEFAULT_PRESETS[i].r,
              g: Number.isFinite(p?.g) ? Math.max(0, Math.min(255, Math.round(p.g))) : DEFAULT_PRESETS[i].g,
              b: Number.isFinite(p?.b) ? Math.max(0, Math.min(255, Math.round(p.b))) : DEFAULT_PRESETS[i].b,
            }))
          : fallback.presets;

      return {
        rgb,
        brightness: Number.isFinite(parsed.brightness)
          ? Math.max(1, Math.min(100, Math.round(parsed.brightness)))
          : fallback.brightness,
        speed: Number.isFinite(parsed.speed)
          ? Math.max(1, Math.min(100, Math.round(parsed.speed)))
          : fallback.speed,
        channelOrder: CHANNEL_ORDERS.includes(parsed.channelOrder)
          ? parsed.channelOrder
          : fallback.channelOrder,
        effectColor1: sanitizeEffectSlot(parsed.effectColor1, fallback.effectColor1),
        effectColor2: sanitizeEffectSlot(parsed.effectColor2, fallback.effectColor2),
        favoriteEffects: sanitizeFavoriteEffects(
          parsed.favoriteEffects,
          fallback.effectColor1,
          fallback.effectColor2
        ),
        presets,
        theme: sanitizeThemeMode(parsed.theme),
        language: i18n.sanitizeLanguageMode(parsed.language),
        autoReconnect:
          typeof parsed.autoReconnect === 'boolean' ? parsed.autoReconnect : fallback.autoReconnect,
      };
    } catch {
      return fallback;
    }
  }

  /**
   * Map speed slider (1..100%) smoothly to full ping-pong cycle duration (A -> B -> A):
   *  - 1%   -> 18.0 s (very slow breathing)
   *  - 55%  -> ~3.5 s
   *  - 100% -> 0.9 s (fast cycling)
   */
  function getCycleDurationMs(speedPercent) {
    const pct = Math.max(1, Math.min(100, Number(speedPercent) || 55));
    return Math.round(18000 * Math.pow(900 / 18000, (pct - 1) / 99));
  }

  /**
   * Evaluate ping-pong transition at phase in [0, 1):
   *  - phase = 0.0 -> Color 1 (u = 0)
   *  - phase = 0.5 -> Color 2 (u = 1)
   *  - phase = 1.0 -> Color 1 (u = 0)
   */
  function sampleDualTransition(color1, color2, phase) {
    const wrapped = ((phase % 1) + 1) % 1;
    const u = 0.5 - 0.5 * Math.cos(wrapped * Math.PI * 2);
    const rgb = lerpRgb(color1, color2, u);
    const brightness = Math.max(
      1,
      Math.min(100, Math.round(color1.brightness + (color2.brightness - color1.brightness) * u))
    );
    return {
      u,
      rgb,
      brightness,
      directionKey: wrapped < 0.5 ? 'effects.dir1to2' : 'effects.dir2to1',
    };
  }

  function bootstrap() {
    const persisted = loadSavedState();

    const state = {
      power: true,
      rgb: persisted.rgb,
      brightness: persisted.brightness,
      mode: 'static', // 'static' | 'effect'
      speed: persisted.speed,
      effectColor1: persisted.effectColor1,
      effectColor2: persisted.effectColor2,
      favoriteEffects: persisted.favoriteEffects,
      selectedFavoriteEffectId: null,
      channelOrder: persisted.channelOrder,
      presets: persisted.presets,
      presetEditMode: false,
      timerEndMs: null,
      timerIntervalId: null,
      theme: persisted.theme,
      resolvedTheme: 'dark',
      language: persisted.language,
      resolvedLanguage: i18n.setLanguageMode(persisted.language),
      autoReconnect: persisted.autoReconnect,
    };

    // Runtime state for the two-color ping-pong loop
    const dualLoop = {
      rafId: null,
      bgIntervalId: null,
      phase: 0,
      lastFrameTs: 0,
      lastBleSentTs: 0,
      lastBleKey: '',
    };

    function saveState() {
      const payload = {
        rgb: state.rgb,
        brightness: state.brightness,
        speed: state.speed,
        channelOrder: state.channelOrder,
        effectColor1: state.effectColor1,
        effectColor2: state.effectColor2,
        favoriteEffects: state.favoriteEffects,
        presets: state.presets,
        theme: state.theme,
        language: state.language,
        autoReconnect: state.autoReconnect,
      };
      if (desktopApi && typeof desktopApi.saveSettings === 'function') {
        try {
          desktopApi.saveSettings(payload);
        } catch {
          // Ignore internal storage write failure
        }
      }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore storage quota or private-mode restrictions
      }
    }

    const $ = (id) => document.getElementById(id);

    const els = {
      metaThemeColor: $('meta-theme-color'),
      desktopTitlebar: $('desktop-titlebar'),
      statusDot: $('status-dot'),
      statusText: $('status-text'),
      statusMeta: $('status-meta'),
      headerTimerBadge: $('header-timer-badge'),
      btnConnectQuick: $('btn-connect-quick'),
      btnConnectAll: $('btn-connect-all'),
      btnDisconnect: $('btn-disconnect'),
      btnOpenSettings: $('btn-open-settings'),

      compatBanner: $('compat-banner'),
      compatTitle: $('compat-title'),
      compatMessage: $('compat-message'),
      reconnectBanner: $('reconnect-banner'),
      reconnectDeviceName: $('reconnect-device-name'),
      btnQuickReconnect: $('btn-quick-reconnect'),
      btnDismissReconnect: $('btn-dismiss-reconnect'),
      unsupportedBanner: $('unsupported-banner'),

      stripContainer: $('led-strip-visualizer'),
      stripModeLabel: $('strip-mode-label'),

      btnPower: $('btn-power'),
      powerStateLabel: $('power-state-label'),
      colorWheelCanvas: $('color-wheel-canvas'),
      colorSwatchPreview: $('color-swatch-preview'),
      hexInput: $('hex-input'),
      btnCopyHex: $('btn-copy-hex'),
      rgbReadout: $('rgb-readout'),
      brightnessSlider: $('brightness-slider'),
      brightnessValue: $('brightness-value'),

      presetsGrid: $('presets-grid'),
      btnPresetEdit: $('btn-preset-edit'),
      btnPresetReset: $('btn-preset-reset'),
      presetEditHint: $('preset-edit-hint'),

      // Two-color dynamic effects
      dualEffectPanel: document.querySelector('.dual-effect-panel'),
      btnEffectToggle: $('btn-effect-toggle'),
      btnEffectSwap: $('btn-effect-swap'),
      effectDirectionLabel: $('effect-direction-label'),
      effectLiveReadout: $('effect-live-readout'),
      effectGradientTrack: $('effect-gradient-track'),
      effectPlayhead: $('effect-playhead'),
      effectSlot1: $('effect-slot-1'),
      effectSlot2: $('effect-slot-2'),
      btnEffectPick1: $('btn-effect-pick-1'),
      btnEffectPick2: $('btn-effect-pick-2'),
      effectColor1Picker: $('effect-color1-picker'),
      effectColor2Picker: $('effect-color2-picker'),
      effectColor1Hex: $('effect-color1-hex'),
      effectColor2Hex: $('effect-color2-hex'),
      effectBrightness1Slider: $('effect-brightness1-slider'),
      effectBrightness2Slider: $('effect-brightness2-slider'),
      effectBrightness1Value: $('effect-brightness1-value'),
      effectBrightness2Value: $('effect-brightness2-value'),
      speedSlider: $('speed-slider'),
      speedValue: $('speed-value'),

      // Saved favorite custom effects
      favEffectsCount: $('fav-effects-count'),
      btnFavEffectOpen: $('btn-fav-effect-open'),
      favEffectForm: $('fav-effect-form'),
      favEffectNameInput: $('fav-effect-name-input'),
      btnFavEffectCancel: $('btn-fav-effect-cancel'),
      favEffectsGrid: $('fav-effects-grid'),

      channelOrderGroup: $('channel-order-group'),
      channelOrderCurrent: $('channel-order-current'),

      timerPresetBtns: document.querySelectorAll('[data-timer-min]'),
      timerCustomInput: $('timer-custom-minutes'),
      btnTimerStart: $('btn-timer-start'),
      btnTimerCancel: $('btn-timer-cancel'),
      timerActiveBox: $('timer-active-box'),
      timerCountdownText: $('timer-countdown-text'),

      // Settings modal
      settingsModal: $('settings-modal'),
      btnSettingsClose: $('btn-settings-close'),
      btnSettingsDone: $('btn-settings-done'),
      settingsThemeGroup: $('settings-theme-group'),
      settingsThemeHint: $('settings-theme-hint'),
      settingsLangGroup: $('settings-lang-group'),
      settingsLangHint: $('settings-lang-hint'),
      settingsAutoReconnect: $('settings-auto-reconnect'),
      settingsConfigDesc: $('settings-config-desc'),
      btnClearConfig: $('btn-clear-config'),
      settingsClearConfirm: $('settings-clear-confirm'),
      btnClearConfigCancel: $('btn-clear-config-cancel'),
      btnClearConfigConfirm: $('btn-clear-config-confirm'),
      settingsVersionTag: $('settings-version-tag'),

      // Desktop Bluetooth device picker & pairing modals
      blePickerModal: $('ble-picker-modal'),
      blePickerSubtitle: $('ble-picker-subtitle'),
      blePickerList: $('ble-picker-list'),
      btnBleFilterQuick: $('btn-ble-filter-quick'),
      btnBleFilterAll: $('btn-ble-filter-all'),
      btnBlePickerClose: $('btn-ble-picker-close'),
      btnBlePickerCancel: $('btn-ble-picker-cancel'),

      blePairingModal: $('ble-pairing-modal'),
      blePairingMessage: $('ble-pairing-message'),
      blePairingForm: $('ble-pairing-form'),
      blePairingPinInput: $('ble-pairing-pin-input'),
      btnBlePairingCancel: $('btn-ble-pairing-cancel'),

      toastContainer: $('toast-container'),
    };

    if (desktopApi) {
      document.documentElement.classList.add('is-desktop-app');
      if (desktopApi.hasCustomTitlebar && els.desktopTitlebar) {
        els.desktopTitlebar.hidden = false;
      }
    }

    const ble = new BleLedController({ throttleMs: 70, autoReconnect: state.autoReconnect });
    const stripVisualizer = new LedStripVisualizer(els.stripContainer, 24);
    let colorWheel = null;
    const systemColorSchemeMedia =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: light)')
        : null;

    /* ---------------------------------------------------------------------- */
    /* Theme & Language Settings                                              */
    /* ---------------------------------------------------------------------- */

    function getAppVersion() {
      if (desktopApi && typeof desktopApi.getAppVersion === 'function') {
        try {
          const ver = desktopApi.getAppVersion();
          if (ver) return String(ver);
        } catch {
          // ignore
        }
      }
      return APP_VERSION_FALLBACK;
    }

    function detectSystemThemeBrowser() {
      return systemColorSchemeMedia && systemColorSchemeMedia.matches ? 'light' : 'dark';
    }

    function applyResolvedTheme(resolved) {
      const safe = resolved === 'light' ? 'light' : 'dark';
      state.resolvedTheme = safe;
      document.documentElement.dataset.resolvedTheme = safe;
      if (els.metaThemeColor) {
        els.metaThemeColor.setAttribute('content', safe === 'light' ? '#f1f5f9' : '#08090d');
      }
      if (colorWheel) {
        colorWheel.render();
      }
      refreshSettingsUI();
    }

    function applyThemeMode(mode, { syncNative = true } = {}) {
      const safeMode = sanitizeThemeMode(mode);
      state.theme = safeMode;

      if (syncNative && desktopApi && typeof desktopApi.setTheme === 'function') {
        if (safeMode === 'light' || safeMode === 'dark') {
          applyResolvedTheme(safeMode);
        }
        desktopApi
          .setTheme(safeMode)
          .then((res) => {
            if (res && state.theme === res.mode) {
              applyResolvedTheme(res.resolved);
            }
          })
          .catch(() => {
            applyResolvedTheme(safeMode === 'system' ? detectSystemThemeBrowser() : safeMode);
          });
        return;
      }

      if (safeMode === 'light' || safeMode === 'dark') {
        applyResolvedTheme(safeMode);
      } else if (desktopApi && typeof desktopApi.getResolvedTheme === 'function') {
        try {
          applyResolvedTheme(desktopApi.getResolvedTheme());
        } catch {
          applyResolvedTheme(detectSystemThemeBrowser());
        }
      } else {
        applyResolvedTheme(detectSystemThemeBrowser());
      }
    }

    function refreshCompatBanner() {
      const compat = checkWebBluetoothSupport();
      if (!compat.supported) {
        els.compatTitle.textContent = compat.title;
        els.compatMessage.textContent = compat.message;
        els.compatBanner.hidden = false;
        els.btnConnectQuick.disabled = true;
        els.btnConnectAll.disabled = true;
      } else {
        els.compatBanner.hidden = true;
      }
    }

    function refreshSettingsUI() {
      if (!els.settingsModal) return;

      els.settingsThemeGroup?.querySelectorAll('[data-theme-option]').forEach((btn) => {
        const active = btn.dataset.themeOption === state.theme;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });

      if (els.settingsThemeHint) {
        if (state.theme === 'system') {
          els.settingsThemeHint.textContent =
            state.resolvedTheme === 'light'
              ? t('settings.themeHintSystemLight')
              : t('settings.themeHintSystemDark');
        } else if (state.theme === 'light') {
          els.settingsThemeHint.textContent = t('settings.themeHintLight');
        } else {
          els.settingsThemeHint.textContent = t('settings.themeHintDark');
        }
      }

      els.settingsLangGroup?.querySelectorAll('[data-lang-option]').forEach((btn) => {
        const active = btn.dataset.langOption === state.language;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });

      if (els.settingsLangHint) {
        if (state.language === 'system') {
          els.settingsLangHint.textContent =
            state.resolvedLanguage === 'ru'
              ? t('settings.langHintSystemRu')
              : t('settings.langHintSystemEn');
        } else if (state.language === 'ru') {
          els.settingsLangHint.textContent = t('settings.langHintRu');
        } else {
          els.settingsLangHint.textContent = t('settings.langHintEn');
        }
      }

      if (els.settingsAutoReconnect) {
        els.settingsAutoReconnect.checked = Boolean(state.autoReconnect);
      }

      if (els.settingsConfigDesc) {
        els.settingsConfigDesc.textContent = desktopApi
          ? t('settings.configDescDesktop')
          : t('settings.configDescWeb');
      }

      if (els.settingsVersionTag) {
        els.settingsVersionTag.textContent = t('settings.versionTag', { version: getAppVersion() });
      }
    }

    function applyLanguageMode(mode) {
      state.language = i18n.sanitizeLanguageMode(mode);
      state.resolvedLanguage = i18n.setLanguageMode(state.language);
      i18n.applyTranslations(document);

      refreshCompatBanner();
      refreshPresetsUI();
      refreshChannelOrderUI();
      updateDynamicTheme();
      refreshDualEffectControls();
      refreshFavoriteEffectsUI();
      updateBleUI(ble.getSnapshot());
      refreshSettingsUI();

      if (blePicker.isOpen) {
        els.blePickerSubtitle.textContent = blePicker.connectingTarget
          ? t('blePicker.connectingTo', { name: blePicker.connectingTarget })
          : t('blePicker.subtitle');
        refreshBlePickerUI();
      }
      if (blePairing.isOpen && blePairing.details) {
        renderBlePairingPrompt(blePairing.details);
      }
    }

    function resetClearConfigConfirmation() {
      if (els.settingsClearConfirm) els.settingsClearConfirm.hidden = true;
      if (els.btnClearConfig) els.btnClearConfig.hidden = false;
    }

    function openSettingsModal() {
      resetClearConfigConfirmation();
      refreshSettingsUI();
      els.settingsModal.hidden = false;
    }

    function closeSettingsModal() {
      if (els.settingsModal.hidden) return;
      els.settingsModal.hidden = true;
      resetClearConfigConfirmation();
    }

    /* ---------------------------------------------------------------------- */
    /* Dynamic Accent & Static Controls Sync                                  */
    /* ---------------------------------------------------------------------- */

    function applyAmbientOutput(rgb, brightnessPercent, isOn) {
      const docRoot = document.documentElement;
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
      const safeAccent = computeContrastAccentRgb(rgb.r, rgb.g, rgb.b);
      const brightRatio = isOn ? Math.max(0.15, brightnessPercent / 100) : 0;

      docRoot.style.setProperty('--led-r', String(rgb.r));
      docRoot.style.setProperty('--led-g', String(rgb.g));
      docRoot.style.setProperty('--led-b', String(rgb.b));
      docRoot.style.setProperty('--led-safe-r', String(safeAccent.r));
      docRoot.style.setProperty('--led-safe-g', String(safeAccent.g));
      docRoot.style.setProperty('--led-safe-b', String(safeAccent.b));
      docRoot.style.setProperty('--led-hex', hex);
      docRoot.style.setProperty('--led-brightness', brightRatio.toFixed(3));
      docRoot.style.setProperty('--led-active', isOn ? '1' : '0');

      stripVisualizer.setOutput(rgb, brightnessPercent, isOn);
    }

    function updateDynamicTheme() {
      const { r, g, b } = state.rgb;
      const hex = rgbToHex(r, g, b);

      els.btnPower.classList.toggle('is-on', state.power);
      els.btnPower.setAttribute('aria-pressed', String(state.power));
      els.powerStateLabel.textContent = state.power ? t('light.powerOn') : t('light.powerOff');

      els.colorSwatchPreview.style.backgroundColor = hex;
      if (document.activeElement !== els.hexInput) {
        els.hexInput.value = hex;
      }
      els.rgbReadout.textContent = `R ${r}  ·  G ${g}  ·  B ${b}`;

      els.brightnessSlider.value = String(state.brightness);
      els.brightnessSlider.style.setProperty('--slider-pct', `${state.brightness}%`);
      els.brightnessValue.textContent = `${state.brightness}%`;

      if (state.mode !== 'effect' || !state.power) {
        applyAmbientOutput(state.rgb, state.brightness, state.power);
        if (!state.power) {
          els.stripModeLabel.textContent = t('strip.off');
        } else {
          els.stripModeLabel.textContent = t('strip.static', {
            hex,
            brightness: state.brightness,
          });
        }
      }
    }

    function refreshDualEffectControls() {
      const c1 = state.effectColor1;
      const c2 = state.effectColor2;
      const hex1 = rgbToHex(c1.r, c1.g, c1.b);
      const hex2 = rgbToHex(c2.r, c2.g, c2.b);
      const isRunning = state.mode === 'effect' && state.power;

      // Panel running state & toggle button
      els.dualEffectPanel?.classList.toggle('is-running', isRunning);
      els.btnEffectToggle.textContent = isRunning ? t('effects.stop') : t('effects.start');
      els.btnEffectToggle.classList.toggle('btn-danger', isRunning);
      els.btnEffectToggle.classList.toggle('btn-primary', !isRunning);

      // Slot 1 styling & inputs
      els.effectSlot1.style.setProperty('--slot-rgb', `${c1.r}, ${c1.g}, ${c1.b}`);
      els.effectSlot1.style.setProperty('--slot-bright', (c1.brightness / 100).toFixed(2));
      els.effectColor1Picker.value = hex1.toLowerCase();
      if (document.activeElement !== els.effectColor1Hex) {
        els.effectColor1Hex.value = hex1;
      }
      els.effectBrightness1Slider.value = String(c1.brightness);
      els.effectBrightness1Slider.style.setProperty('--slider-pct', `${c1.brightness}%`);
      els.effectBrightness1Value.textContent = `${c1.brightness}%`;

      // Slot 2 styling & inputs
      els.effectSlot2.style.setProperty('--slot-rgb', `${c2.r}, ${c2.g}, ${c2.b}`);
      els.effectSlot2.style.setProperty('--slot-bright', (c2.brightness / 100).toFixed(2));
      els.effectColor2Picker.value = hex2.toLowerCase();
      if (document.activeElement !== els.effectColor2Hex) {
        els.effectColor2Hex.value = hex2;
      }
      els.effectBrightness2Slider.value = String(c2.brightness);
      els.effectBrightness2Slider.style.setProperty('--slider-pct', `${c2.brightness}%`);
      els.effectBrightness2Value.textContent = `${c2.brightness}%`;

      // Gradient track reflects both chosen colors AND their relative brightness
      const [s1r, s1g, s1b] = scaleRgbByBrightness(c1.r, c1.g, c1.b, Math.max(15, c1.brightness));
      const [s2r, s2g, s2b] = scaleRgbByBrightness(c2.r, c2.g, c2.b, Math.max(15, c2.brightness));
      els.effectGradientTrack.style.background = `linear-gradient(90deg, rgb(${s1r}, ${s1g}, ${s1b}) 0%, rgb(${s2r}, ${s2g}, ${s2b}) 100%)`;

      // Speed slider + readable cycle time
      const cycleSec = (getCycleDurationMs(state.speed) / 1000).toFixed(1);
      els.speedSlider.value = String(state.speed);
      els.speedSlider.style.setProperty('--slider-pct', `${state.speed}%`);
      els.speedValue.textContent = t('effects.speedValue', { speed: state.speed, sec: cycleSec });

      if (!isRunning) {
        els.effectDirectionLabel.textContent =
          state.mode === 'effect' && !state.power ? t('effects.pausedOff') : t('effects.stopped');
        els.effectLiveReadout.textContent = `${hex1} (${c1.brightness}%) ⇄ ${hex2} (${c2.brightness}%)`;
      }
    }

    function refreshFavoriteEffectsUI() {
      els.favEffectsCount.textContent = String(state.favoriteEffects.length);
      renderFavoriteEffects(
        els.favEffectsGrid,
        state.favoriteEffects,
        state.selectedFavoriteEffectId
      );
    }

    function refreshPresetsUI() {
      const currentHex = rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b);
      renderPresets(els.presetsGrid, state.presets, currentHex, state.presetEditMode);
      els.btnPresetEdit.classList.toggle('is-active', state.presetEditMode);
      els.btnPresetEdit.textContent = state.presetEditMode
        ? t('light.presetDone')
        : t('light.presetEdit');
      els.presetEditHint.hidden = !state.presetEditMode;
    }

    function refreshChannelOrderUI() {
      els.channelOrderCurrent.textContent = state.channelOrder;
      els.channelOrderGroup.querySelectorAll('[data-order]').forEach((btn) => {
        const active = btn.dataset.order === state.channelOrder;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    /* ---------------------------------------------------------------------- */
    /* BLE Command Dispatchers                                                */
    /* ---------------------------------------------------------------------- */

    function sendCurrentColor({ throttled = false } = {}) {
      if (!ble.isConnected) return;
      const profile = ble.activeProfile;
      const packet = buildColorPacket(
        profile,
        state.rgb.r,
        state.rgb.g,
        state.rgb.b,
        state.brightness,
        state.channelOrder
      );
      const label = `COLOR ${rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b)} [${state.channelOrder}]`;
      if (throttled) {
        ble.sendThrottled(packet, label);
      } else {
        ble.sendImmediate(packet, label, { cancelPending: true }).catch(() => {});
      }
    }

    function sendCurrentBrightness({ throttled = false } = {}) {
      if (!ble.isConnected) return;
      const profile = ble.activeProfile;
      const packet = buildBrightnessPacket(profile, state.brightness, state.rgb, state.channelOrder);
      const label = `BRIGHTNESS ${state.brightness}%`;
      if (throttled) {
        ble.sendThrottled(packet, label);
      } else {
        ble.sendImmediate(packet, label, { cancelPending: true }).catch(() => {});
      }
    }

    function sendPower(isOn, labelPrefix = 'POWER') {
      if (!ble.isConnected) return;
      const packet = buildPowerPacket(ble.activeProfile, isOn);
      ble
        .sendImmediate(packet, `${labelPrefix} ${isOn ? 'ON' : 'OFF'}`, { cancelPending: true })
        .catch(() => {});
    }

    function prepareBleForDualEffect() {
      if (!ble.isConnected) return;
      // On ELK-BLEDOM, set hardware brightness to 100% once so atomic brightness-scaled
      // RGB frames achieve full dynamic range without desync flicker.
      if (ble.activeProfile === PROFILES.ELK_BLEDOM) {
        const fullBright = buildBrightnessPacket(
          PROFILES.ELK_BLEDOM,
          100,
          state.effectColor1,
          state.channelOrder
        );
        ble.sendImmediate(fullBright, 'EFFECT BRIGHTNESS 100%', { cancelPending: true }).catch(() => {});
      }
    }

    /* ---------------------------------------------------------------------- */
    /* Two-Color Ping-Pong Animation Engine                                   */
    /* ---------------------------------------------------------------------- */

    function stepDualEffect(now) {
      if (state.mode !== 'effect' || !state.power) {
        stopDualLoopTimers();
        return;
      }

      if (!dualLoop.lastFrameTs) {
        dualLoop.lastFrameTs = now;
      }
      const dt = Math.min(250, Math.max(0, now - dualLoop.lastFrameTs));
      dualLoop.lastFrameTs = now;

      const cycleMs = getCycleDurationMs(state.speed);
      dualLoop.phase = (dualLoop.phase + dt / cycleMs) % 1;

      const sample = sampleDualTransition(state.effectColor1, state.effectColor2, dualLoop.phase);
      const liveHex = rgbToHex(sample.rgb.r, sample.rgb.g, sample.rgb.b);
      const hex1 = rgbToHex(state.effectColor1.r, state.effectColor1.g, state.effectColor1.b);
      const hex2 = rgbToHex(state.effectColor2.r, state.effectColor2.g, state.effectColor2.b);

      // Update live UI visuals (60fps when visible)
      applyAmbientOutput(sample.rgb, sample.brightness, true);
      els.effectPlayhead.style.setProperty('--playhead-pct', `${(sample.u * 100).toFixed(2)}%`);
      els.effectPlayhead.style.setProperty('--playhead-color', liveHex);
      els.effectDirectionLabel.textContent = t(sample.directionKey);
      els.effectLiveReadout.textContent = t('effects.liveReadout', {
        hex: liveHex,
        brightness: sample.brightness,
      });
      els.stripModeLabel.textContent = t('strip.loop', {
        hex1,
        b1: state.effectColor1.brightness,
        hex2,
        b2: state.effectColor2.brightness,
        liveHex,
        liveBrightness: sample.brightness,
      });

      // Transmit atomic brightness-scaled RGB packet to BLE strip on steady cadence
      if (ble.isConnected && now - dualLoop.lastBleSentTs >= EFFECT_BLE_INTERVAL_MS) {
        const [sr, sg, sb] = scaleRgbByBrightness(
          sample.rgb.r,
          sample.rgb.g,
          sample.rgb.b,
          sample.brightness
        );
        const key = `${sr},${sg},${sb},${state.channelOrder},${ble.activeProfile}`;
        if (key !== dualLoop.lastBleKey) {
          dualLoop.lastBleKey = key;
          dualLoop.lastBleSentTs = now;
          const pkt = buildScaledColorPacket(
            ble.activeProfile,
            sample.rgb.r,
            sample.rgb.g,
            sample.rgb.b,
            sample.brightness,
            state.channelOrder
          );
          ble.sendThrottled(pkt, `LOOP ${liveHex} (${sample.brightness}%)`);
        }
      }
    }

    function stopDualLoopTimers() {
      if (dualLoop.rafId !== null) {
        cancelAnimationFrame(dualLoop.rafId);
        dualLoop.rafId = null;
      }
      if (dualLoop.bgIntervalId !== null) {
        clearInterval(dualLoop.bgIntervalId);
        dualLoop.bgIntervalId = null;
      }
      dualLoop.lastFrameTs = 0;
    }

    function startDualLoopTimers() {
      stopDualLoopTimers();
      dualLoop.lastFrameTs = performance.now();
      dualLoop.lastBleSentTs = 0;
      dualLoop.lastBleKey = '';

      const onRaf = (ts) => {
        if (state.mode !== 'effect' || !state.power) {
          dualLoop.rafId = null;
          return;
        }
        stepDualEffect(ts);
        dualLoop.rafId = requestAnimationFrame(onRaf);
      };
      dualLoop.rafId = requestAnimationFrame(onRaf);

      // Keep BLE transitions running smoothly even if the browser tab goes into background
      dualLoop.bgIntervalId = setInterval(() => {
        if (document.hidden && state.mode === 'effect' && state.power) {
          stepDualEffect(performance.now());
        }
      }, 100);
    }

    function startDualEffect({ resetPhase = true } = {}) {
      const wasOff = !state.power;
      state.mode = 'effect';
      state.power = true;
      if (resetPhase) {
        dualLoop.phase = 0;
      }

      if (wasOff) {
        sendPower(true);
      }
      prepareBleForDualEffect();

      updateDynamicTheme();
      refreshDualEffectControls();
      startDualLoopTimers();
    }

    function stopDualEffect({ restoreStatic = true } = {}) {
      const wasRunning = state.mode === 'effect';
      state.mode = 'static';
      stopDualLoopTimers();

      updateDynamicTheme();
      refreshDualEffectControls();

      if (wasRunning && restoreStatic && state.power && ble.isConnected) {
        if (ble.activeProfile === PROFILES.ELK_BLEDOM) {
          sendCurrentBrightness({ throttled: false });
        }
        sendCurrentColor({ throttled: false });
      }
    }

    /* ---------------------------------------------------------------------- */
    /* BLE UI Synchronization                                                 */
    /* ---------------------------------------------------------------------- */

    function updateBleUI(snap) {
      const statusPill = els.statusDot.closest('.status-pill');

      if (snap.isConnecting) {
        els.statusText.textContent = t('header.status.connecting');
        els.statusMeta.textContent = t('header.meta.connecting');
        statusPill?.setAttribute('data-state', 'connecting');
      } else if (snap.isConnected) {
        els.statusText.textContent = t('header.status.connected');
        const protoLabel = snap.isUnsupportedDevice
          ? t('ble.unsupportedController')
          : snap.profileMeta.shortLabel;
        els.statusMeta.textContent = `${snap.deviceName} · ${protoLabel}`;
        statusPill?.setAttribute('data-state', 'connected');
      } else {
        els.statusText.textContent = t('header.status.disconnected');
        els.statusMeta.textContent = t('header.meta.disconnected');
        statusPill?.setAttribute('data-state', 'disconnected');
      }

      const compat = checkWebBluetoothSupport();
      const busy = snap.isConnecting;
      els.btnConnectQuick.disabled = busy || !compat.supported;
      els.btnConnectAll.disabled = busy || !compat.supported;
      els.btnDisconnect.hidden = !snap.isConnected;
      els.btnConnectQuick.hidden = snap.isConnected;

      els.unsupportedBanner.hidden = !snap.isUnsupportedDevice;

      if (snap.isConnected) {
        els.reconnectBanner.hidden = true;
      }
    }

    /* ---------------------------------------------------------------------- */
    /* Sleep Timer                                                            */
    /* ---------------------------------------------------------------------- */

    function updateTimerDisplay() {
      if (!state.timerEndMs) {
        els.timerActiveBox.hidden = true;
        els.headerTimerBadge.hidden = true;
        return;
      }
      const remainingSec = Math.max(0, Math.ceil((state.timerEndMs - Date.now()) / 1000));
      const formatted = formatCountdown(remainingSec);
      els.timerActiveBox.hidden = false;
      els.timerCountdownText.textContent = formatted;
      els.headerTimerBadge.hidden = false;
      els.headerTimerBadge.textContent = `⏱ ${formatted}`;
    }

    function cancelSleepTimer({ silent = false } = {}) {
      if (state.timerIntervalId) {
        clearInterval(state.timerIntervalId);
        state.timerIntervalId = null;
      }
      state.timerEndMs = null;
      updateTimerDisplay();
      if (!silent) {
        showToast(els.toastContainer, t('toast.timerCancelled'), 'info');
      }
    }

    function startSleepTimer(minutes) {
      const mins = Number(minutes);
      if (!Number.isFinite(mins) || mins < 1 || mins > 720) {
        showToast(els.toastContainer, t('toast.timerInvalid'), 'warn');
        return;
      }

      cancelSleepTimer({ silent: true });

      state.timerEndMs = Date.now() + Math.round(mins * 60 * 1000);
      updateTimerDisplay();

      state.timerIntervalId = setInterval(() => {
        const remainingSec = Math.ceil((state.timerEndMs - Date.now()) / 1000);
        if (remainingSec <= 0) {
          cancelSleepTimer({ silent: true });
          state.power = false;
          stopDualLoopTimers();
          sendPower(false, 'TIMER');
          updateDynamicTheme();
          refreshDualEffectControls();
          showToast(els.toastContainer, t('toast.timerExpired'), 'info', 5000);
          return;
        }
        updateTimerDisplay();
      }, 500);

      showToast(els.toastContainer, t('toast.timerStarted', { mins }), 'success');
    }

    /* ---------------------------------------------------------------------- */
    /* Desktop Bluetooth Device Picker & Pairing Modals                       */
    /* ---------------------------------------------------------------------- */

    const blePicker = {
      isOpen: false,
      filterMode: 'quick', // 'quick' | 'all'
      devices: [],
      activeRequestPromise: null,
      cancelledByUser: false,
      connectingTarget: null,
    };

    const blePairing = {
      isOpen: false,
      details: null,
    };

    function refreshBlePickerUI() {
      const isQuick = blePicker.filterMode === 'quick';
      els.btnBleFilterQuick.classList.toggle('is-active', isQuick);
      els.btnBleFilterQuick.setAttribute('aria-selected', String(isQuick));
      els.btnBleFilterAll.classList.toggle('is-active', !isQuick);
      els.btnBleFilterAll.setAttribute('aria-selected', String(!isQuick));

      renderBleDeviceList(els.blePickerList, blePicker.devices, {
        filterMode: blePicker.filterMode,
        prefixes: QUICK_SCAN_NAME_PREFIXES,
        onSelect: (dev) => {
          if (!desktopApi || !blePicker.isOpen) return;
          const label = dev.deviceName?.trim() || dev.deviceId;
          blePicker.connectingTarget = label;
          els.blePickerSubtitle.textContent = t('blePicker.connectingTo', { name: label });
          desktopApi.selectBluetoothDevice(dev.deviceId);
        },
      });
    }

    function openBlePickerModal(filterMode) {
      blePicker.filterMode = filterMode;
      blePicker.isOpen = true;
      blePicker.cancelledByUser = false;
      blePicker.connectingTarget = null;
      els.blePickerSubtitle.textContent = t('blePicker.subtitle');
      els.blePickerModal.hidden = false;
      refreshBlePickerUI();
    }

    function closeBlePickerModal({ cancelScan = false } = {}) {
      if (!blePicker.isOpen && !cancelScan) return;
      blePicker.isOpen = false;
      blePicker.connectingTarget = null;
      els.blePickerModal.hidden = true;
      if (cancelScan && desktopApi) {
        blePicker.cancelledByUser = true;
        desktopApi.cancelBluetoothScan();
      }
    }

    function renderBlePairingPrompt(details) {
      const kind = details?.pairingKind || 'confirm';
      const target = details?.deviceId || t('blePairing.fallbackTarget');

      if (kind === 'providePin') {
        els.blePairingMessage.textContent = t('blePairing.providePin', { target });
        els.blePairingPinInput.hidden = false;
      } else if (kind === 'confirmPin') {
        els.blePairingMessage.textContent = t('blePairing.confirmPin', {
          pin: details?.pin || '',
          target,
        });
        els.blePairingPinInput.hidden = true;
      } else {
        els.blePairingMessage.textContent = t('blePairing.confirm', { target });
        els.blePairingPinInput.hidden = true;
      }
    }

    function openBlePairingModal(details) {
      blePairing.isOpen = true;
      blePairing.details = details || {};
      els.blePairingPinInput.value = '';
      renderBlePairingPrompt(blePairing.details);

      els.blePairingModal.hidden = false;
      if (!els.blePairingPinInput.hidden) {
        els.blePairingPinInput.focus();
      }
    }

    function closeBlePairingModal(response) {
      if (!blePairing.isOpen) return;
      blePairing.isOpen = false;
      blePairing.details = null;
      els.blePairingModal.hidden = true;
      if (desktopApi) {
        desktopApi.sendBluetoothPairingResponse(response);
      }
    }

    async function connectWithDesktopPicker(scanAll) {
      const targetFilter = scanAll ? 'all' : 'quick';
      openBlePickerModal(targetFilter);

      // Reuse an already-running scan if user previously closed the modal before any device appeared
      if (blePicker.activeRequestPromise) {
        desktopApi.resumeBluetoothScan();
        refreshBlePickerUI();
        return;
      }

      blePicker.devices = [];
      refreshBlePickerUI();
      desktopApi.beginBluetoothScan();

      const reqPromise = navigator.bluetooth.requestDevice(ble.buildRequestOptions({ scanAll: true }));
      blePicker.activeRequestPromise = reqPromise;

      try {
        const device = await reqPromise;
        blePicker.activeRequestPromise = null;
        closeBlePickerModal({ cancelScan: false });
        await ble.connectToDevice(device);
      } catch (err) {
        blePicker.activeRequestPromise = null;
        const wasCancelled = blePicker.cancelledByUser || err?.name === 'NotFoundError';
        closeBlePickerModal({ cancelScan: false });
        if (!wasCancelled) {
          showToast(els.toastContainer, err?.message || t('ble.errConnectFailed'), 'error');
        }
      }
    }

    /* ---------------------------------------------------------------------- */
    /* Clear Configuration                                                    */
    /* ---------------------------------------------------------------------- */

    async function clearAllConfig() {
      if (state.mode === 'effect') {
        stopDualEffect({ restoreStatic: false });
      }
      cancelSleepTimer({ silent: true });

      els.favEffectForm.hidden = true;
      els.favEffectNameInput.value = '';

      const defaults = createDefaultState();
      state.rgb = defaults.rgb;
      state.brightness = defaults.brightness;
      state.speed = defaults.speed;
      state.channelOrder = defaults.channelOrder;
      state.effectColor1 = defaults.effectColor1;
      state.effectColor2 = defaults.effectColor2;
      state.favoriteEffects = defaults.favoriteEffects;
      state.selectedFavoriteEffectId = null;
      state.presets = defaults.presets;
      state.presetEditMode = false;
      state.theme = defaults.theme;
      state.language = defaults.language;
      state.autoReconnect = defaults.autoReconnect;

      ble.autoReconnect = state.autoReconnect;
      dualLoop.lastBleKey = '';

      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore
      }

      let resolvedThemeFromDesktop = null;
      if (desktopApi && typeof desktopApi.clearSettings === 'function') {
        try {
          const res = await desktopApi.clearSettings();
          if (res && (res.resolvedTheme === 'light' || res.resolvedTheme === 'dark')) {
            resolvedThemeFromDesktop = res.resolvedTheme;
          }
        } catch {
          // ignore
        }
      }

      if (colorWheel) {
        colorWheel.setRgb(state.rgb.r, state.rgb.g, state.rgb.b);
      }

      if (resolvedThemeFromDesktop) {
        applyResolvedTheme(resolvedThemeFromDesktop);
      } else {
        applyThemeMode(state.theme, { syncNative: !desktopApi });
      }

      applyLanguageMode(state.language);
      resetClearConfigConfirmation();
      showToast(els.toastContainer, t('toast.configCleared'), 'success');
    }

    /* ---------------------------------------------------------------------- */
    /* Event Wiring                                                           */
    /* ---------------------------------------------------------------------- */

    function bindDualSlotEvents(slotKey, pickerEl, hexEl, brightSliderEl, pickFromWheelBtn) {
      pickerEl.addEventListener('input', () => {
        const parsed = hexToRgb(pickerEl.value);
        if (!parsed) return;
        state[slotKey] = { ...state[slotKey], ...parsed };
        dualLoop.lastBleKey = '';
        refreshDualEffectControls();
      });

      pickerEl.addEventListener('change', () => {
        saveState();
      });

      const applySlotHex = () => {
        const parsed = hexToRgb(hexEl.value);
        if (!parsed) {
          const cur = state[slotKey];
          hexEl.value = rgbToHex(cur.r, cur.g, cur.b);
          showToast(els.toastContainer, t('toast.invalidHex', { example: '#FF6A00' }), 'warn');
          return;
        }
        state[slotKey] = { ...state[slotKey], ...parsed };
        dualLoop.lastBleKey = '';
        saveState();
        refreshDualEffectControls();
      };

      hexEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applySlotHex();
          hexEl.blur();
        }
      });
      hexEl.addEventListener('blur', applySlotHex);

      brightSliderEl.addEventListener('input', () => {
        state[slotKey].brightness = Math.max(1, Math.min(100, Number(brightSliderEl.value)));
        dualLoop.lastBleKey = '';
        refreshDualEffectControls();
      });

      brightSliderEl.addEventListener('change', () => {
        saveState();
      });

      pickFromWheelBtn.addEventListener('click', () => {
        state[slotKey] = {
          r: state.rgb.r,
          g: state.rgb.g,
          b: state.rgb.b,
          brightness: state.brightness,
        };
        dualLoop.lastBleKey = '';
        saveState();
        refreshDualEffectControls();
        const label = slotKey === 'effectColor1' ? t('effects.color1') : t('effects.color2');
        showToast(
          els.toastContainer,
          `${label}: ${rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b)} (${state.brightness}%)`,
          'success',
          2200
        );
      });
    }

    function setupEvents() {
      ble.addEventListener('statechange', (e) => updateBleUI(e.detail));

      ble.addEventListener('connected', (e) => {
        const snap = e.detail;
        if (state.mode === 'effect' && state.power) {
          prepareBleForDualEffect();
          dualLoop.lastBleKey = '';
        }
        showToast(
          els.toastContainer,
          snap.isUnsupportedDevice
            ? t('toast.connectedUnsupported', { name: snap.deviceName })
            : t('toast.connected', { name: snap.deviceName, profile: snap.profileMeta.shortLabel }),
          snap.isUnsupportedDevice ? 'warn' : 'success'
        );
      });

      ble.addEventListener('disconnected', (e) => {
        const { unexpected, deviceName, canReconnect } = e.detail;
        if (unexpected && canReconnect) {
          els.reconnectDeviceName.textContent = deviceName;
          els.reconnectBanner.hidden = false;
          showToast(
            els.toastContainer,
            t('toast.disconnectedUnexpected', { name: deviceName }),
            'warn',
            4500
          );
        } else if (!unexpected) {
          showToast(els.toastContainer, t('toast.disconnected', { name: deviceName }), 'info');
        }
      });

      if (desktopApi) {
        desktopApi.onBluetoothDevices((devices) => {
          blePicker.devices = Array.isArray(devices) ? devices : [];
          if (blePicker.isOpen) {
            refreshBlePickerUI();
          }
        });

        desktopApi.onBluetoothPairingRequest((details) => {
          openBlePairingModal(details);
        });

        if (typeof desktopApi.onSystemThemeUpdated === 'function') {
          desktopApi.onSystemThemeUpdated((resolved) => {
            if (state.theme === 'system') {
              applyResolvedTheme(resolved);
            }
          });
        }
      }

      if (systemColorSchemeMedia) {
        const onMediaChange = (e) => {
          if (!desktopApi && state.theme === 'system') {
            applyResolvedTheme(e.matches ? 'light' : 'dark');
          }
        };
        if (typeof systemColorSchemeMedia.addEventListener === 'function') {
          systemColorSchemeMedia.addEventListener('change', onMediaChange);
        } else if (typeof systemColorSchemeMedia.addListener === 'function') {
          systemColorSchemeMedia.addListener(onMediaChange);
        }
      }

      window.addEventListener('languagechange', () => {
        if (state.language === 'system') {
          applyLanguageMode('system');
        }
      });

      // Settings Modal Events
      els.btnOpenSettings.addEventListener('click', openSettingsModal);
      els.btnSettingsClose.addEventListener('click', closeSettingsModal);
      els.btnSettingsDone.addEventListener('click', closeSettingsModal);
      els.settingsModal.addEventListener('click', (e) => {
        if (e.target === els.settingsModal) {
          closeSettingsModal();
        }
      });

      els.settingsThemeGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-theme-option]');
        if (!btn) return;
        const opt = sanitizeThemeMode(btn.dataset.themeOption);
        if (opt === state.theme) return;
        applyThemeMode(opt, { syncNative: true });
        saveState();
      });

      els.settingsLangGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-lang-option]');
        if (!btn) return;
        const opt = i18n.sanitizeLanguageMode(btn.dataset.langOption);
        if (opt === state.language) return;
        applyLanguageMode(opt);
        saveState();
      });

      els.settingsAutoReconnect.addEventListener('change', () => {
        state.autoReconnect = Boolean(els.settingsAutoReconnect.checked);
        ble.autoReconnect = state.autoReconnect;
        saveState();
      });

      els.btnClearConfig.addEventListener('click', () => {
        els.btnClearConfig.hidden = true;
        els.settingsClearConfirm.hidden = false;
      });

      els.btnClearConfigCancel.addEventListener('click', resetClearConfigConfirmation);

      els.btnClearConfigConfirm.addEventListener('click', () => {
        clearAllConfig();
      });

      els.btnBleFilterQuick.addEventListener('click', () => {
        blePicker.filterMode = 'quick';
        refreshBlePickerUI();
      });

      els.btnBleFilterAll.addEventListener('click', () => {
        blePicker.filterMode = 'all';
        refreshBlePickerUI();
      });

      els.btnBlePickerClose.addEventListener('click', () => closeBlePickerModal({ cancelScan: true }));
      els.btnBlePickerCancel.addEventListener('click', () => closeBlePickerModal({ cancelScan: true }));
      els.blePickerModal.addEventListener('click', (e) => {
        if (e.target === els.blePickerModal) {
          closeBlePickerModal({ cancelScan: true });
        }
      });

      els.blePairingForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const kind = blePairing.details?.pairingKind;
        if (kind === 'providePin') {
          const pin = els.blePairingPinInput.value.trim();
          closeBlePairingModal(pin ? { confirmed: true, pin } : { confirmed: false });
        } else {
          closeBlePairingModal({ confirmed: true });
        }
      });

      els.btnBlePairingCancel.addEventListener('click', () => {
        closeBlePairingModal({ confirmed: false });
      });

      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === ',' && !e.shiftKey && !e.altKey) {
          const tag = document.activeElement?.tagName;
          if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
            e.preventDefault();
            if (els.settingsModal.hidden) openSettingsModal();
            else closeSettingsModal();
          }
          return;
        }
        if (e.key !== 'Escape') return;
        if (blePairing.isOpen) {
          closeBlePairingModal({ confirmed: false });
        } else if (blePicker.isOpen) {
          closeBlePickerModal({ cancelScan: true });
        } else if (!els.settingsModal.hidden) {
          closeSettingsModal();
        }
      });

      const handleConnect = async (scanAll) => {
        if (desktopApi) {
          await connectWithDesktopPicker(scanAll);
          return;
        }
        try {
          await ble.connect({ scanAll });
        } catch (err) {
          if (err?.name !== 'NotFoundError') {
            showToast(els.toastContainer, err?.message || t('ble.errConnectFailed'), 'error');
          }
        }
      };

      els.btnConnectQuick.addEventListener('click', () => handleConnect(false));
      els.btnConnectAll.addEventListener('click', () => handleConnect(true));
      els.btnDisconnect.addEventListener('click', () => ble.disconnect());

      els.btnQuickReconnect.addEventListener('click', async () => {
        try {
          await ble.reconnect();
        } catch (err) {
          showToast(
            els.toastContainer,
            t('toast.reconnectFailed', { err: err?.message || err }),
            'error'
          );
        }
      });

      els.btnDismissReconnect.addEventListener('click', () => {
        els.reconnectBanner.hidden = true;
      });

      // Power Button
      els.btnPower.addEventListener('click', () => {
        state.power = !state.power;
        sendPower(state.power);
        if (!state.power) {
          stopDualLoopTimers();
          updateDynamicTheme();
          refreshDualEffectControls();
        } else if (state.mode === 'effect') {
          prepareBleForDualEffect();
          updateDynamicTheme();
          refreshDualEffectControls();
          startDualLoopTimers();
        } else {
          updateDynamicTheme();
          refreshDualEffectControls();
        }
      });

      // Static Color Wheel
      colorWheel = new ColorWheel(els.colorWheelCanvas, {
        onInput: (rgb) => {
          state.rgb = rgb;
          const wasEffect = state.mode === 'effect';
          if (wasEffect) {
            stopDualEffect({ restoreStatic: false });
          }
          if (!state.power) {
            state.power = true;
            sendPower(true);
          }
          if (wasEffect && ble.isConnected && ble.activeProfile === PROFILES.ELK_BLEDOM) {
            sendCurrentBrightness({ throttled: false });
          }
          updateDynamicTheme();
          refreshPresetsUI();
          sendCurrentColor({ throttled: true });
        },
        onChange: (rgb) => {
          state.rgb = rgb;
          saveState();
          sendCurrentColor({ throttled: true });
        },
      });
      colorWheel.setRgb(state.rgb.r, state.rgb.g, state.rgb.b);

      const applyHexInput = () => {
        const parsed = hexToRgb(els.hexInput.value);
        if (!parsed) {
          els.hexInput.value = rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b);
          showToast(els.toastContainer, t('toast.invalidHex', { example: '#FF7A00' }), 'warn');
          return;
        }
        state.rgb = parsed;
        if (state.mode === 'effect') {
          stopDualEffect({ restoreStatic: false });
        }
        if (!state.power) {
          state.power = true;
          sendPower(true);
        }
        colorWheel.setRgb(parsed.r, parsed.g, parsed.b);
        updateDynamicTheme();
        refreshPresetsUI();
        saveState();
        if (ble.isConnected && ble.activeProfile === PROFILES.ELK_BLEDOM) {
          sendCurrentBrightness({ throttled: false });
        }
        sendCurrentColor({ throttled: false });
      };

      els.hexInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          applyHexInput();
          els.hexInput.blur();
        }
      });
      els.hexInput.addEventListener('blur', applyHexInput);

      els.btnCopyHex.addEventListener('click', async () => {
        const hex = rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b);
        try {
          await navigator.clipboard.writeText(hex);
          showToast(els.toastContainer, t('toast.hexCopied', { hex }), 'success', 2000);
        } catch {
          showToast(els.toastContainer, t('toast.hexCurrent', { hex }), 'info', 2000);
        }
      });

      // Static Brightness Slider
      els.brightnessSlider.addEventListener('input', () => {
        state.brightness = Number(els.brightnessSlider.value);
        if (state.mode === 'effect') {
          stopDualEffect({ restoreStatic: false });
          sendCurrentColor({ throttled: false });
        }
        updateDynamicTheme();
        sendCurrentBrightness({ throttled: true });
      });
      els.brightnessSlider.addEventListener('change', () => {
        state.brightness = Number(els.brightnessSlider.value);
        saveState();
        sendCurrentBrightness({ throttled: true });
      });

      // Presets
      els.presetsGrid.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-preset-index]');
        if (!btn) return;
        const idx = Number(btn.dataset.presetIndex);
        const preset = state.presets[idx];
        if (!preset) return;

        if (state.presetEditMode) {
          state.presets[idx] = {
            ...preset,
            r: state.rgb.r,
            g: state.rgb.g,
            b: state.rgb.b,
          };
          state.presetEditMode = false;
          saveState();
          refreshPresetsUI();
          showToast(
            els.toastContainer,
            t('toast.presetUpdated', {
              name: getPresetDisplayName(preset),
              hex: rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b),
            }),
            'success'
          );
          return;
        }

        state.rgb = { r: preset.r, g: preset.g, b: preset.b };
        const wasEffect = state.mode === 'effect';
        if (wasEffect) {
          stopDualEffect({ restoreStatic: false });
        }
        if (!state.power) {
          state.power = true;
          sendPower(true);
        }
        colorWheel.setRgb(state.rgb.r, state.rgb.g, state.rgb.b);
        updateDynamicTheme();
        refreshPresetsUI();
        saveState();
        if (wasEffect && ble.isConnected && ble.activeProfile === PROFILES.ELK_BLEDOM) {
          sendCurrentBrightness({ throttled: false });
        }
        sendCurrentColor({ throttled: false });
      });

      els.btnPresetEdit.addEventListener('click', () => {
        state.presetEditMode = !state.presetEditMode;
        refreshPresetsUI();
      });

      els.btnPresetReset.addEventListener('click', () => {
        state.presets = DEFAULT_PRESETS.map((p) => ({ ...p }));
        state.presetEditMode = false;
        saveState();
        refreshPresetsUI();
        showToast(els.toastContainer, t('toast.presetsReset'), 'info');
      });

      // Two-Color Ping-Pong Dynamic Effect Controls
      els.btnEffectToggle.addEventListener('click', () => {
        if (state.mode === 'effect' && state.power) {
          stopDualEffect({ restoreStatic: true });
        } else {
          startDualEffect({ resetPhase: true });
        }
      });

      els.btnEffectSwap.addEventListener('click', () => {
        const tmp = state.effectColor1;
        state.effectColor1 = state.effectColor2;
        state.effectColor2 = tmp;
        dualLoop.lastBleKey = '';
        saveState();
        refreshDualEffectControls();
        showToast(els.toastContainer, t('toast.colorsSwapped'), 'info', 2000);
      });

      bindDualSlotEvents(
        'effectColor1',
        els.effectColor1Picker,
        els.effectColor1Hex,
        els.effectBrightness1Slider,
        els.btnEffectPick1
      );
      bindDualSlotEvents(
        'effectColor2',
        els.effectColor2Picker,
        els.effectColor2Hex,
        els.effectBrightness2Slider,
        els.btnEffectPick2
      );

      els.speedSlider.addEventListener('input', () => {
        state.speed = Number(els.speedSlider.value);
        refreshDualEffectControls();
      });

      els.speedSlider.addEventListener('change', () => {
        state.speed = Number(els.speedSlider.value);
        saveState();
        refreshDualEffectControls();
      });

      // Saved Favorite Custom Effects
      const closeFavEffectForm = () => {
        els.favEffectForm.hidden = true;
        els.favEffectNameInput.value = '';
      };

      els.btnFavEffectOpen.addEventListener('click', () => {
        const willOpen = els.favEffectForm.hidden;
        els.favEffectForm.hidden = !willOpen;
        if (willOpen) {
          els.favEffectNameInput.value = '';
          els.favEffectNameInput.focus();
        }
      });

      els.btnFavEffectCancel.addEventListener('click', closeFavEffectForm);

      els.favEffectForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const rawName = els.favEffectNameInput.value.trim();
        const name =
          rawName || t('effects.favDefaultName', { index: state.favoriteEffects.length + 1 });

        const entry = {
          id: `fx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: name.slice(0, 36),
          color1: { ...state.effectColor1 },
          color2: { ...state.effectColor2 },
          speed: state.speed,
        };

        state.favoriteEffects.unshift(entry);
        state.selectedFavoriteEffectId = entry.id;
        saveState();
        closeFavEffectForm();
        refreshFavoriteEffectsUI();
        showToast(els.toastContainer, t('toast.favSaved', { name: entry.name }), 'success');
      });

      els.favEffectsGrid.addEventListener('click', (e) => {
        const actionBtn = e.target.closest('[data-fav-fx-action]');
        if (!actionBtn) return;
        const card = actionBtn.closest('[data-fav-effect-id]');
        if (!card) return;
        const fxId = card.dataset.favEffectId;
        const fx = state.favoriteEffects.find((item) => item.id === fxId);
        if (!fx) return;

        const action = actionBtn.dataset.favFxAction;

        if (action === 'load') {
          // Load settings into the two-color editor WITHOUT applying/starting immediately
          state.effectColor1 = { ...fx.color1 };
          state.effectColor2 = { ...fx.color2 };
          state.speed = fx.speed;
          state.selectedFavoriteEffectId = fx.id;
          dualLoop.lastBleKey = '';

          if (state.mode === 'effect') {
            stopDualEffect({ restoreStatic: true });
          }

          saveState();
          refreshDualEffectControls();
          refreshFavoriteEffectsUI();
          showToast(els.toastContainer, t('toast.favLoaded', { name: fx.name }), 'info', 3200);
          return;
        }

        if (action === 'update') {
          fx.color1 = { ...state.effectColor1 };
          fx.color2 = { ...state.effectColor2 };
          fx.speed = state.speed;
          state.selectedFavoriteEffectId = fx.id;
          saveState();
          refreshFavoriteEffectsUI();
          showToast(els.toastContainer, t('toast.favUpdated', { name: fx.name }), 'success');
          return;
        }

        if (action === 'delete') {
          state.favoriteEffects = state.favoriteEffects.filter((item) => item.id !== fxId);
          if (state.selectedFavoriteEffectId === fxId) {
            state.selectedFavoriteEffectId = null;
          }
          saveState();
          refreshFavoriteEffectsUI();
          showToast(els.toastContainer, t('toast.favDeleted', { name: fx.name }), 'info');
        }
      });

      // Channel Order Calibration
      els.channelOrderGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-order]');
        if (!btn) return;
        const order = btn.dataset.order;
        if (!CHANNEL_ORDERS.includes(order)) return;

        state.channelOrder = order;
        dualLoop.lastBleKey = '';
        saveState();
        refreshChannelOrderUI();
        showToast(els.toastContainer, t('toast.channelOrder', { order }), 'info', 2200);

        if (ble.isConnected && state.power && state.mode === 'static') {
          sendCurrentColor({ throttled: false });
        }
      });

      // Sleep Timer
      els.timerPresetBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          const mins = Number(btn.dataset.timerMin);
          startSleepTimer(mins);
        });
      });

      els.btnTimerStart.addEventListener('click', () => {
        startSleepTimer(els.timerCustomInput.value);
      });

      els.timerCustomInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          startSleepTimer(els.timerCustomInput.value);
        }
      });

      els.btnTimerCancel.addEventListener('click', () => cancelSleepTimer());
    }

    setupEvents();
    applyThemeMode(state.theme, { syncNative: Boolean(desktopApi) });
    applyLanguageMode(state.language);
    updateTimerDisplay();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);

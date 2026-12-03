/**
 * Main Application Entry Point
 * Works directly via file:// (<script defer>) and over HTTP/HTTPS.
 *
 * Coordinates state, localStorage persistence, Favorite LED Strips (with fixed MAC),
 * BLE controller, ColorWheel, LED Strip indicator, Presets, Effects, Calibration,
 * Sleep Timer & Debug Console.
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});
  const {
    CHANNEL_ORDERS,
    EFFECTS,
    buildPowerPacket,
    buildColorPacket,
    buildBrightnessPacket,
    buildEffectPackets,
    buildSpeedPacket,
    parseHexString,
    formatUuidLabel,
    extractMacFromText,
  } = ns.protocols;

  const { BleLedController, checkWebBluetoothSupport } = ns.ble;

  const {
    DEFAULT_PRESETS,
    ColorWheel,
    LedStripVisualizer,
    rgbToHex,
    hexToRgb,
    renderPresets,
    renderEffects,
    normalizeMac,
    renderFavorites,
    renderGattTree,
    appendLogEntry,
    showToast,
    formatCountdown,
  } = ns.ui;

  const STORAGE_KEY = 'rgb_bledom_settings_v1';

  /* ------------------------------------------------------------------------ */
  /* State & Persistence                                                      */
  /* ------------------------------------------------------------------------ */

  function sanitizeFavorites(rawList) {
    if (!Array.isArray(rawList)) return [];
    const result = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!name) continue;
      const macInfo = normalizeMac(item.mac || '');
      result.push({
        id:
          typeof item.id === 'string' && item.id
            ? item.id
            : `fav_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: name.slice(0, 40),
        mac: macInfo.valid ? macInfo.formatted : '',
        deviceId: typeof item.deviceId === 'string' ? item.deviceId : '',
        bleName: typeof item.bleName === 'string' ? item.bleName.trim().slice(0, 40) : '',
        profile: typeof item.profile === 'string' ? item.profile : '',
        channelOrder: CHANNEL_ORDERS.includes(item.channelOrder) ? item.channelOrder : 'RGB',
        createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      });
    }
    return result;
  }

  function loadSavedState() {
    const fallback = {
      rgb: { r: 255, g: 158, b: 44 },
      brightness: 85,
      speed: 55,
      channelOrder: 'RGB',
      effectId: EFFECTS[0].id,
      presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
      favorites: [],
      debugOpen: false,
    };

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);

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
        effectId: EFFECTS.some((e) => e.id === parsed.effectId) ? parsed.effectId : fallback.effectId,
        presets,
        favorites: sanitizeFavorites(parsed.favorites),
        debugOpen: Boolean(parsed.debugOpen),
      };
    } catch {
      return fallback;
    }
  }

  function bootstrap() {
    const persisted = loadSavedState();

    const state = {
      power: true,
      rgb: persisted.rgb,
      brightness: persisted.brightness,
      mode: 'static', // 'static' | 'effect'
      effectId: persisted.effectId,
      effectCategory: 'all',
      speed: persisted.speed,
      channelOrder: persisted.channelOrder,
      presets: persisted.presets,
      presetEditMode: false,
      favorites: persisted.favorites,
      activeFavoriteId: null,
      pendingFavoriteBindId: null,
      favoriteFormMode: null, // 'add-current' | 'add-manual' | 'edit' | null
      editingFavoriteId: null,
      debugOpen: persisted.debugOpen,
      packetCount: 0,
      timerEndMs: null,
      timerIntervalId: null,
    };

    function saveState() {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            rgb: state.rgb,
            brightness: state.brightness,
            speed: state.speed,
            channelOrder: state.channelOrder,
            effectId: state.effectId,
            presets: state.presets,
            favorites: state.favorites,
            debugOpen: state.debugOpen,
          })
        );
      } catch {
        // Ignore storage quota or private-mode restrictions
      }
    }

    const $ = (id) => document.getElementById(id);

    const els = {
      statusDot: $('status-dot'),
      statusText: $('status-text'),
      statusMeta: $('status-meta'),
      headerTimerBadge: $('header-timer-badge'),
      btnConnectQuick: $('btn-connect-quick'),
      btnConnectAll: $('btn-connect-all'),
      btnFavoriteCurrent: $('btn-favorite-current'),
      btnDisconnect: $('btn-disconnect'),

      compatBanner: $('compat-banner'),
      compatTitle: $('compat-title'),
      compatMessage: $('compat-message'),
      reconnectBanner: $('reconnect-banner'),
      reconnectDeviceName: $('reconnect-device-name'),
      btnQuickReconnect: $('btn-quick-reconnect'),
      btnDismissReconnect: $('btn-dismiss-reconnect'),
      manualBanner: $('manual-banner'),
      btnOpenManualDebug: $('btn-open-manual-debug'),

      // Favorites
      favoritesCount: $('favorites-count'),
      btnFavAddCurrent: $('btn-fav-add-current'),
      btnFavAddManual: $('btn-fav-add-manual'),
      favoriteForm: $('favorite-form'),
      favoriteFormTitle: $('favorite-form-title'),
      favDeviceIdBadge: $('fav-device-id-badge'),
      favNameInput: $('fav-name-input'),
      favMacInput: $('fav-mac-input'),
      favBleNameInput: $('fav-blename-input'),
      favMacHint: $('fav-mac-hint'),
      btnFavCancel: $('btn-fav-cancel'),
      favoritesGrid: $('favorites-grid'),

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

      effectFilterBar: $('effect-filter-bar'),
      effectsGrid: $('effects-grid'),
      speedSlider: $('speed-slider'),
      speedValue: $('speed-value'),
      btnReturnStatic: $('btn-return-static'),

      channelOrderGroup: $('channel-order-group'),
      channelOrderCurrent: $('channel-order-current'),

      timerPresetBtns: document.querySelectorAll('[data-timer-min]'),
      timerCustomInput: $('timer-custom-minutes'),
      btnTimerStart: $('btn-timer-start'),
      btnTimerCancel: $('btn-timer-cancel'),
      timerActiveBox: $('timer-active-box'),
      timerCountdownText: $('timer-countdown-text'),

      debugToggleBtn: $('debug-toggle-btn'),
      debugBody: $('debug-body'),
      debugPacketBadge: $('debug-packet-badge'),
      protocolSelect: $('protocol-override-select'),
      activeTargetReadout: $('active-target-readout'),
      gattTreeContainer: $('gatt-tree-container'),
      logContainer: $('debug-log-container'),
      btnClearLog: $('btn-clear-log'),
      btnCopyLog: $('btn-copy-log'),
      manualHexForm: $('manual-hex-form'),
      manualHexInput: $('manual-hex-input'),

      toastContainer: $('toast-container'),
    };

    const ble = new BleLedController({ throttleMs: 70, autoReconnect: true });
    const stripVisualizer = new LedStripVisualizer(els.stripContainer, 24);
    let colorWheel = null;

    /* ---------------------------------------------------------------------- */
    /* Favorites Helpers                                                      */
    /* ---------------------------------------------------------------------- */

    function macHexOnly(mac) {
      return String(mac || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    }

    function findMatchingFavorite(snap) {
      if (!snap || !snap.isConnected) return null;

      // 1. Exact browser BluetoothDevice ID match (most reliable for identical ELK-BLEDOM strips)
      if (snap.deviceId) {
        const byId = state.favorites.find((f) => f.deviceId && f.deviceId === snap.deviceId);
        if (byId) return byId;
      }

      // Only consider favorites that are NOT already bound to a DIFFERENT physical deviceId
      const compatibleFavorites = state.favorites.filter(
        (f) => !f.deviceId || !snap.deviceId || f.deviceId === snap.deviceId
      );

      // 2. Match by auto-detected MAC (exact full MAC or matching suffix)
      const detHex = macHexOnly(snap.detectedMac || extractMacFromText(snap.bleName)?.mac);
      if (detHex.length >= 4) {
        const exactMac = compatibleFavorites.find((f) => macHexOnly(f.mac) === detHex);
        if (exactMac) return exactMac;

        const suffixMatches = compatibleFavorites.filter((f) => {
          const fh = macHexOnly(f.mac);
          if (fh.length < 4) return false;
          return (
            (detHex.length === 12 && fh.length < 12 && detHex.endsWith(fh)) ||
            (fh.length === 12 && detHex.length < 12 && fh.endsWith(detHex))
          );
        });
        if (suffixMatches.length === 1) return suffixMatches[0];
      }

      // 3. Exact advertised BLE name match (ONLY for unbound favorites when unique)
      if (snap.bleName) {
        const matches = compatibleFavorites.filter(
          (f) => !f.deviceId && f.bleName && f.bleName.toLowerCase() === snap.bleName.toLowerCase()
        );
        if (matches.length === 1) return matches[0];
      }

      return null;
    }

    function getActiveFavorite() {
      if (!state.activeFavoriteId) return null;
      return state.favorites.find((f) => f.id === state.activeFavoriteId) || null;
    }

    function refreshFavoritesUI(snap = ble.getSnapshot()) {
      const compat = checkWebBluetoothSupport();
      els.favoritesCount.textContent = String(state.favorites.length);

      const canAddCurrent = Boolean(snap.isConnected && !state.activeFavoriteId);
      els.btnFavoriteCurrent.hidden = !canAddCurrent;
      els.btnFavAddCurrent.hidden = !canAddCurrent;

      renderFavorites(els.favoritesGrid, state.favorites, state.activeFavoriteId, {
        isConnected: snap.isConnected,
        isConnecting: snap.isConnecting,
        btSupported: compat.supported,
      });
    }

    function updateFavoriteMacHint(mode, snap) {
      if (mode !== 'add-current') {
        els.favMacHint.textContent =
          'MAC-адрес (например, BE:37:3E:01:43:F8 из окна выбора Chrome) служит заметкой для отличия одинаковых лент. Привязка выполняется по уникальному ID устройства Web Bluetooth.';
        return;
      }

      const detectedMac = snap.detectedMac || extractMacFromText(snap.bleName)?.mac || '';
      const isFull = snap.detectedMacFull || macHexOnly(detectedMac).length === 12;
      const source = snap.detectedMacSource || (detectedMac ? 'имя BLE' : '');

      if (detectedMac && isFull) {
        els.favMacHint.textContent = `MAC-адрес определён автоматически (${source}).`;
      } else if (detectedMac) {
        els.favMacHint.textContent = `Определён фрагмент MAC (${detectedMac}) из «${source}». Можно сохранить его или дополнить до полного адреса из окна выбора Chrome.`;
      } else {
        els.favMacHint.textContent =
          'Окно выбора Chrome показывает MAC в скобках только пользователю — по правилам безопасности Web Bluetooth браузер не передаёт его сайту (а ELK-BLEDOM не отдаёт MAC по GATT). Лента уже уникально привязана по BLE ID выше, поэтому поле MAC необязательно — впишите его только если хотите видеть подсказку при выборе.';
      }
    }

    function setDeviceIdBadge(deviceId) {
      if (deviceId) {
        const shortId = deviceId.length > 14 ? `${deviceId.slice(0, 12)}…` : deviceId;
        els.favDeviceIdBadge.textContent = `BLE ID: ${shortId}`;
        els.favDeviceIdBadge.title = `Уникальный ID Web Bluetooth: ${deviceId}`;
        els.favDeviceIdBadge.hidden = false;
      } else {
        els.favDeviceIdBadge.hidden = true;
      }
    }

    function openFavoriteForm(mode, fav = null) {
      state.favoriteFormMode = mode;
      state.editingFavoriteId = fav ? fav.id : null;

      if (mode === 'edit' && fav) {
        els.favoriteFormTitle.textContent = `Редактировать «${fav.name}»`;
        els.favNameInput.value = fav.name;
        els.favMacInput.value = fav.mac || '';
        els.favBleNameInput.value = fav.bleName || '';
        setDeviceIdBadge(fav.deviceId);
        updateFavoriteMacHint('edit', ble.getSnapshot());
      } else if (mode === 'add-current') {
        const snap = ble.getSnapshot();
        const autoMac = snap.detectedMac || extractMacFromText(snap.bleName)?.mac || '';
        els.favoriteFormTitle.textContent = 'Добавить подключённую ленту в избранное';
        els.favNameInput.value = snap.bleName || '';
        els.favMacInput.value = autoMac;
        els.favBleNameInput.value = snap.bleName || '';
        setDeviceIdBadge(snap.deviceId);
        updateFavoriteMacHint('add-current', snap);
      } else {
        els.favoriteFormTitle.textContent = 'Добавить ленту в избранное';
        els.favNameInput.value = '';
        els.favMacInput.value = '';
        els.favBleNameInput.value = '';
        setDeviceIdBadge('');
        updateFavoriteMacHint('add-manual', ble.getSnapshot());
      }

      els.favoriteForm.hidden = false;
      els.favNameInput.focus();
      els.favNameInput.select();
    }

    function closeFavoriteForm() {
      state.favoriteFormMode = null;
      state.editingFavoriteId = null;
      els.favoriteForm.hidden = true;
      els.favoriteForm.reset();
    }

    /* ---------------------------------------------------------------------- */
    /* Dynamic Theme & Visual Sync                                            */
    /* ---------------------------------------------------------------------- */

    function updateDynamicTheme() {
      const docRoot = document.documentElement;
      const { r, g, b } = state.rgb;
      const hex = rgbToHex(r, g, b);
      const brightRatio = state.power ? Math.max(0.15, state.brightness / 100) : 0;

      docRoot.style.setProperty('--led-r', String(r));
      docRoot.style.setProperty('--led-g', String(g));
      docRoot.style.setProperty('--led-b', String(b));
      docRoot.style.setProperty('--led-hex', hex);
      docRoot.style.setProperty('--led-brightness', brightRatio.toFixed(3));
      docRoot.style.setProperty('--led-active', state.power ? '1' : '0');

      els.btnPower.classList.toggle('is-on', state.power);
      els.btnPower.setAttribute('aria-pressed', String(state.power));
      els.powerStateLabel.textContent = state.power ? 'Включено' : 'Выключено';

      els.colorSwatchPreview.style.backgroundColor = hex;
      if (document.activeElement !== els.hexInput) {
        els.hexInput.value = hex;
      }
      els.rgbReadout.textContent = `R ${r}  ·  G ${g}  ·  B ${b}`;

      els.brightnessSlider.value = String(state.brightness);
      els.brightnessSlider.style.setProperty('--slider-pct', `${state.brightness}%`);
      els.brightnessValue.textContent = `${state.brightness}%`;

      els.speedSlider.value = String(state.speed);
      els.speedSlider.style.setProperty('--slider-pct', `${state.speed}%`);
      els.speedValue.textContent = `${state.speed}%`;

      const activeEffect = EFFECTS.find((e) => e.id === state.effectId) || null;
      if (!state.power) {
        els.stripModeLabel.textContent = 'Лента выключена';
      } else if (state.mode === 'effect' && activeEffect) {
        els.stripModeLabel.textContent = `Эффект: ${activeEffect.name} · Скорость ${state.speed}%`;
      } else {
        els.stripModeLabel.textContent = `Статический цвет ${hex} · Яркость ${state.brightness}%`;
      }

      els.btnReturnStatic.hidden = state.mode !== 'effect';

      stripVisualizer.update({
        power: state.power,
        rgb: state.rgb,
        brightness: state.brightness,
        mode: state.mode,
        effect: activeEffect,
        speed: state.speed,
      });
    }

    function refreshPresetsUI() {
      const currentHex = rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b);
      renderPresets(els.presetsGrid, state.presets, currentHex, state.presetEditMode);
      els.btnPresetEdit.classList.toggle('is-active', state.presetEditMode);
      els.btnPresetEdit.textContent = state.presetEditMode ? 'Готово' : 'Перезаписать';
      els.presetEditHint.hidden = !state.presetEditMode;
    }

    function refreshEffectsUI() {
      const filtered =
        state.effectCategory === 'all'
          ? EFFECTS
          : EFFECTS.filter((fx) => fx.category === state.effectCategory);
      renderEffects(els.effectsGrid, filtered, state.effectId, state.mode === 'effect');

      els.effectFilterBar.querySelectorAll('[data-category]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.category === state.effectCategory);
      });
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

    function sendEffect(effectId) {
      if (!ble.isConnected) return;
      const packets = buildEffectPackets(ble.activeProfile, effectId, state.speed);
      const fx = EFFECTS.find((e) => e.id === effectId);
      const name = fx ? fx.id.toUpperCase() : 'EFFECT';
      packets.forEach((pkt, idx) => {
        const label = idx === 0 ? `MODE ${name}` : `SPEED ${state.speed}%`;
        ble.sendImmediate(pkt, label, { cancelPending: idx === 0 }).catch(() => {});
      });
    }

    function sendSpeed({ throttled = false } = {}) {
      if (!ble.isConnected || state.mode !== 'effect') return;
      const packet = buildSpeedPacket(ble.activeProfile, state.effectId, state.speed);
      const label = `SPEED ${state.speed}%`;
      if (throttled) {
        ble.sendThrottled(packet, label);
      } else {
        ble.sendImmediate(packet, label, { cancelPending: true }).catch(() => {});
      }
    }

    /* ---------------------------------------------------------------------- */
    /* BLE UI Synchronization                                                 */
    /* ---------------------------------------------------------------------- */

    function updateBleUI(snap) {
      const statusPill = els.statusDot.closest('.status-pill');

      if (!snap.isConnected) {
        state.activeFavoriteId = null;
      } else if (!state.activeFavoriteId) {
        const matched = findMatchingFavorite(snap);
        if (matched) {
          state.activeFavoriteId = matched.id;
        }
      }

      const activeFav = getActiveFavorite();

      if (snap.isConnecting) {
        els.statusText.textContent = 'Подключение...';
        els.statusMeta.textContent = 'Поиск сервисов GATT';
        statusPill?.setAttribute('data-state', 'connecting');
      } else if (snap.isConnected) {
        const displayName = activeFav ? activeFav.name : snap.deviceName;
        const protoLabel = snap.needsManualCharacteristic
          ? 'Ручной выбор характеристики'
          : snap.profileMeta.shortLabel;
        const favMetaBits = [activeFav?.mac || snap.detectedMac, protoLabel].filter(Boolean).join(' · ');
        const rawMetaBits = [snap.deviceName, snap.detectedMac, protoLabel].filter(Boolean).join(' · ');

        els.statusText.textContent = activeFav ? `★ ${displayName}` : 'Подключено';
        els.statusMeta.textContent = activeFav ? favMetaBits : rawMetaBits;
        statusPill?.setAttribute('data-state', 'connected');
      } else {
        els.statusText.textContent = 'Отключено';
        els.statusMeta.textContent = 'Подключите Bluetooth-ленту';
        statusPill?.setAttribute('data-state', 'disconnected');
      }

      const compat = checkWebBluetoothSupport();
      const busy = snap.isConnecting;
      els.btnConnectQuick.disabled = busy || !compat.supported;
      els.btnConnectAll.disabled = busy || !compat.supported;
      els.btnDisconnect.hidden = !snap.isConnected;
      els.btnConnectQuick.hidden = snap.isConnected;

      els.manualBanner.hidden = !snap.needsManualCharacteristic;

      if (snap.isConnected) {
        els.reconnectBanner.hidden = true;
      }

      els.protocolSelect.value = snap.protocolOverride;
      if (snap.activeCharUuid) {
        els.activeTargetReadout.textContent = `TX: ${formatUuidLabel(snap.activeCharUuid)} (${snap.profileMeta.shortLabel})`;
      } else if (snap.isConnected) {
        els.activeTargetReadout.textContent = 'TX: не выбрана (выберите ниже)';
      } else {
        els.activeTargetReadout.textContent = 'Нет активного подключения';
      }

      refreshFavoritesUI(snap);

      renderGattTree(els.gattTreeContainer, snap.servicesTree, snap.activeCharUuid, (svcUuid, charUuid) => {
        const ok = ble.selectCharacteristic(svcUuid, charUuid);
        if (ok) {
          showToast(
            els.toastContainer,
            `Выбрана характеристика ${formatUuidLabel(charUuid)} для записи`,
            'success'
          );
        }
      });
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
        showToast(els.toastContainer, 'Таймер автовыключения отменён', 'info');
      }
    }

    function startSleepTimer(minutes) {
      const mins = Number(minutes);
      if (!Number.isFinite(mins) || mins < 1 || mins > 720) {
        showToast(els.toastContainer, 'Укажите время таймера от 1 до 720 минут', 'warn');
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
          sendPower(false, 'TIMER');
          updateDynamicTheme();
          showToast(els.toastContainer, 'Таймер истёк — светодиодная лента выключена', 'info', 5000);
          return;
        }
        updateTimerDisplay();
      }, 500);

      showToast(els.toastContainer, `Таймер автовыключения установлен на ${mins} мин`, 'success');
    }

    /* ---------------------------------------------------------------------- */
    /* Debug Console Accordion                                                */
    /* ---------------------------------------------------------------------- */

    function setDebugOpen(isOpen) {
      state.debugOpen = Boolean(isOpen);
      els.debugBody.hidden = !state.debugOpen;
      els.debugToggleBtn.setAttribute('aria-expanded', String(state.debugOpen));
      els.debugToggleBtn.closest('.debug-panel')?.classList.toggle('is-open', state.debugOpen);
      saveState();
    }

    /* ---------------------------------------------------------------------- */
    /* Event Wiring                                                           */
    /* ---------------------------------------------------------------------- */

    function setupEvents() {
      ble.addEventListener('statechange', (e) => updateBleUI(e.detail));

      ble.addEventListener('connected', (e) => {
        const snap = e.detail;

        // Bind pending favorite if connection was initiated from a favorite card
        let matchedFav = null;
        const existingById = snap.deviceId
          ? state.favorites.find((f) => f.deviceId && f.deviceId === snap.deviceId)
          : null;

        if (state.pendingFavoriteBindId) {
          const pendingId = state.pendingFavoriteBindId;
          state.pendingFavoriteBindId = null;

          if (existingById && existingById.id !== pendingId) {
            // User selected a different strip that is already saved as another favorite
            matchedFav = existingById;
          } else {
            const targetFav = state.favorites.find((f) => f.id === pendingId);
            if (targetFav) {
              targetFav.deviceId = snap.deviceId || targetFav.deviceId;
              targetFav.bleName = snap.bleName || targetFav.bleName;
              targetFav.profile = snap.detectedProfile || targetFav.profile;
              if (snap.detectedMac && macHexOnly(snap.detectedMac).length > macHexOnly(targetFav.mac).length) {
                targetFav.mac = snap.detectedMac;
              }
              matchedFav = targetFav;
              saveState();
            }
          }
        }

        if (!matchedFav) {
          matchedFav = findMatchingFavorite(snap);
          if (matchedFav) {
            let changed = false;
            if (snap.deviceId && !matchedFav.deviceId) {
              matchedFav.deviceId = snap.deviceId;
              changed = true;
            }
            if (snap.bleName && !matchedFav.bleName) {
              matchedFav.bleName = snap.bleName;
              changed = true;
            }
            if (snap.detectedMac && macHexOnly(snap.detectedMac).length > macHexOnly(matchedFav.mac).length) {
              matchedFav.mac = snap.detectedMac;
              changed = true;
            }
            if (changed) saveState();
          }
        }

        state.activeFavoriteId = matchedFav ? matchedFav.id : null;

        // Apply favorite's saved channel order if present
        if (matchedFav && CHANNEL_ORDERS.includes(matchedFav.channelOrder)) {
          state.channelOrder = matchedFav.channelOrder;
          refreshChannelOrderUI();
        }

        updateBleUI(snap);

        const labelName = matchedFav ? matchedFav.name : snap.deviceName;
        showToast(
          els.toastContainer,
          snap.needsManualCharacteristic
            ? `Подключено к «${labelName}» — выберите характеристику записи вручную`
            : `Подключено к «${labelName}» (${snap.profileMeta.shortLabel})`,
          snap.needsManualCharacteristic ? 'warn' : 'success'
        );
      });

      ble.addEventListener('mac-detected', (e) => {
        const snap = e.detail;
        if (!snap.detectedMac) return;

        // Live-fill open "add-current" form if empty or only had a shorter suffix
        if (
          state.favoriteFormMode === 'add-current' &&
          !els.favoriteForm.hidden &&
          macHexOnly(snap.detectedMac).length > macHexOnly(els.favMacInput.value).length
        ) {
          els.favMacInput.value = snap.detectedMac;
          updateFavoriteMacHint('add-current', snap);
        }

        // Upgrade matched/active favorite if its MAC was empty or partial
        const activeFav = getActiveFavorite() || findMatchingFavorite(snap);
        if (activeFav) {
          let changed = false;
          if (!state.activeFavoriteId) {
            state.activeFavoriteId = activeFav.id;
          }
          if (macHexOnly(snap.detectedMac).length > macHexOnly(activeFav.mac).length) {
            activeFav.mac = snap.detectedMac;
            changed = true;
          }
          if (changed) {
            saveState();
            updateBleUI(snap);
          }
        }
      });

      ble.addEventListener('disconnected', (e) => {
        const { unexpected, deviceName, canReconnect } = e.detail;
        const activeFav = getActiveFavorite();
        const displayName = activeFav ? activeFav.name : deviceName;
        state.activeFavoriteId = null;

        if (unexpected && canReconnect) {
          els.reconnectDeviceName.textContent = displayName;
          els.reconnectBanner.hidden = false;
          showToast(els.toastContainer, `Соединение с «${displayName}» прервано`, 'warn', 4500);
        } else if (!unexpected) {
          showToast(els.toastContainer, `Отключено от «${displayName}»`, 'info');
        }
      });

      ble.addEventListener('manual-required', () => {
        setDebugOpen(true);
        els.gattTreeContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });

      ble.addEventListener('log', (e) => {
        const entry = e.detail;
        if (entry.hex) {
          state.packetCount += 1;
          els.debugPacketBadge.textContent = `${state.packetCount} TX`;
        }
        appendLogEntry(els.logContainer, entry);
      });

      const handleConnect = async (scanAll) => {
        state.pendingFavoriteBindId = null;
        try {
          await ble.connect({ scanAll });
        } catch (err) {
          if (err?.name !== 'NotFoundError') {
            showToast(els.toastContainer, err?.message || 'Ошибка подключения Bluetooth', 'error');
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
          showToast(els.toastContainer, `Не удалось переподключиться: ${err?.message || err}`, 'error');
        }
      });

      els.btnDismissReconnect.addEventListener('click', () => {
        els.reconnectBanner.hidden = true;
      });

      els.btnOpenManualDebug.addEventListener('click', () => {
        setDebugOpen(true);
        els.gattTreeContainer.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });

      /* -- Favorites Events -- */
      const openAddCurrent = () => {
        if (!ble.isConnected) return;
        openFavoriteForm('add-current');
        els.favoriteForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };

      els.btnFavoriteCurrent.addEventListener('click', openAddCurrent);
      els.btnFavAddCurrent.addEventListener('click', openAddCurrent);
      els.btnFavAddManual.addEventListener('click', () => openFavoriteForm('add-manual'));
      els.btnFavCancel.addEventListener('click', () => closeFavoriteForm());

      els.favBleNameInput.addEventListener('input', () => {
        if (els.favMacInput.value.trim()) return;
        const extracted = extractMacFromText(els.favBleNameInput.value);
        if (extracted?.mac) {
          els.favMacInput.value = extracted.mac;
        }
      });

      els.favoriteForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = els.favNameInput.value.trim();
        if (!name) {
          showToast(els.toastContainer, 'Введите название ленты', 'warn');
          els.favNameInput.focus();
          return;
        }

        const macInfo = normalizeMac(els.favMacInput.value);
        if (!macInfo.valid) {
          showToast(
            els.toastContainer,
            'Некорректный MAC-адрес. Введите полный адрес AA:BB:CC:DD:EE:FF или HEX-суффикс (например, 0A:1B:2C)',
            'warn',
            4200
          );
          els.favMacInput.focus();
          return;
        }

        const bleName = els.favBleNameInput.value.trim();

        // Check for duplicate MAC address (excluding current editing item)
        if (macInfo.formatted) {
          const dup = state.favorites.find(
            (f) => f.mac === macInfo.formatted && f.id !== state.editingFavoriteId
          );
          if (dup) {
            showToast(
              els.toastContainer,
              `MAC-адрес ${macInfo.formatted} уже сохранён у ленты «${dup.name}»`,
              'warn',
              4000
            );
            return;
          }
        }

        if (state.favoriteFormMode === 'edit' && state.editingFavoriteId) {
          const target = state.favorites.find((f) => f.id === state.editingFavoriteId);
          if (target) {
            target.name = name;
            target.mac = macInfo.formatted;
            target.bleName = bleName;
            saveState();
            closeFavoriteForm();
            updateBleUI(ble.getSnapshot());
            showToast(els.toastContainer, `Лента «${name}» обновлена`, 'success');
          }
          return;
        }

        const snap = ble.getSnapshot();
        const isCurrent = state.favoriteFormMode === 'add-current' && snap.isConnected;
        const newFav = {
          id: `fav_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name,
          mac: macInfo.formatted,
          deviceId: isCurrent ? snap.deviceId || '' : '',
          bleName: bleName || (isCurrent ? snap.bleName || '' : ''),
          profile: isCurrent ? snap.detectedProfile || '' : '',
          channelOrder: state.channelOrder,
          createdAt: Date.now(),
        };

        state.favorites.unshift(newFav);
        if (isCurrent) {
          state.activeFavoriteId = newFav.id;
        }

        saveState();
        closeFavoriteForm();
        updateBleUI(ble.getSnapshot());
        showToast(els.toastContainer, `Лента «${name}» добавлена в избранное`, 'success');
      });

      els.favoritesGrid.addEventListener('click', async (e) => {
        const actionBtn = e.target.closest('[data-fav-action]');
        if (!actionBtn) return;
        const card = actionBtn.closest('[data-favorite-id]');
        if (!card) return;
        const favId = card.dataset.favoriteId;
        const fav = state.favorites.find((f) => f.id === favId);
        if (!fav) return;

        const action = actionBtn.dataset.favAction;

        if (action === 'edit') {
          openFavoriteForm('edit', fav);
          return;
        }

        if (action === 'delete') {
          state.favorites = state.favorites.filter((f) => f.id !== favId);
          if (state.activeFavoriteId === favId) {
            state.activeFavoriteId = null;
          }
          if (state.editingFavoriteId === favId) {
            closeFavoriteForm();
          }
          saveState();
          updateBleUI(ble.getSnapshot());
          showToast(els.toastContainer, `Лента «${fav.name}» удалена из избранного`, 'info');
          return;
        }

        if (action === 'connect') {
          state.pendingFavoriteBindId = fav.id;
          if (fav.mac && !ble.hasCachedDevice(fav.deviceId)) {
            showToast(
              els.toastContainer,
              `Выберите в окне браузера: ${fav.bleName || fav.name} (${fav.mac})`,
              'info',
              5000
            );
          }
          try {
            await ble.connectToFavorite(fav);
          } catch (err) {
            state.pendingFavoriteBindId = null;
            if (err?.name !== 'NotFoundError') {
              showToast(
                els.toastContainer,
                err?.message || `Не удалось подключиться к «${fav.name}»`,
                'error'
              );
            }
          }
        }
      });

      /* -- Light Controls -- */
      els.btnPower.addEventListener('click', () => {
        state.power = !state.power;
        updateDynamicTheme();
        sendPower(state.power);
      });

      colorWheel = new ColorWheel(els.colorWheelCanvas, {
        onInput: (rgb) => {
          state.rgb = rgb;
          state.mode = 'static';
          if (!state.power) {
            state.power = true;
            sendPower(true);
          }
          updateDynamicTheme();
          refreshPresetsUI();
          refreshEffectsUI();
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
          showToast(els.toastContainer, 'Введите корректный HEX-цвет (например #FF7A00)', 'warn');
          return;
        }
        state.rgb = parsed;
        state.mode = 'static';
        if (!state.power) {
          state.power = true;
          sendPower(true);
        }
        colorWheel.setRgb(parsed.r, parsed.g, parsed.b);
        updateDynamicTheme();
        refreshPresetsUI();
        refreshEffectsUI();
        saveState();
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
          showToast(els.toastContainer, `Цвет ${hex} скопирован`, 'success', 2000);
        } catch {
          showToast(els.toastContainer, `Текущий цвет: ${hex}`, 'info', 2000);
        }
      });

      els.brightnessSlider.addEventListener('input', () => {
        state.brightness = Number(els.brightnessSlider.value);
        updateDynamicTheme();
        sendCurrentBrightness({ throttled: true });
      });
      els.brightnessSlider.addEventListener('change', () => {
        state.brightness = Number(els.brightnessSlider.value);
        saveState();
        sendCurrentBrightness({ throttled: true });
      });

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
            `Пресет «${preset.name}» обновлён на ${rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b)}`,
            'success'
          );
          return;
        }

        state.rgb = { r: preset.r, g: preset.g, b: preset.b };
        state.mode = 'static';
        if (!state.power) {
          state.power = true;
          sendPower(true);
        }
        colorWheel.setRgb(state.rgb.r, state.rgb.g, state.rgb.b);
        updateDynamicTheme();
        refreshPresetsUI();
        refreshEffectsUI();
        saveState();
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
        showToast(els.toastContainer, 'Пресеты сброшены к значениям по умолчанию', 'info');
      });

      els.effectFilterBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-category]');
        if (!btn) return;
        state.effectCategory = btn.dataset.category;
        refreshEffectsUI();
      });

      els.effectsGrid.addEventListener('click', (e) => {
        const card = e.target.closest('[data-effect-id]');
        if (!card) return;
        const effectId = card.dataset.effectId;
        state.effectId = effectId;
        state.mode = 'effect';
        if (!state.power) {
          state.power = true;
          sendPower(true);
        }
        updateDynamicTheme();
        refreshEffectsUI();
        saveState();
        sendEffect(effectId);
      });

      els.btnReturnStatic.addEventListener('click', () => {
        state.mode = 'static';
        updateDynamicTheme();
        refreshEffectsUI();
        sendCurrentColor({ throttled: false });
      });

      els.speedSlider.addEventListener('input', () => {
        state.speed = Number(els.speedSlider.value);
        updateDynamicTheme();
        sendSpeed({ throttled: true });
      });

      els.speedSlider.addEventListener('change', () => {
        state.speed = Number(els.speedSlider.value);
        saveState();
        sendSpeed({ throttled: true });
      });

      els.channelOrderGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-order]');
        if (!btn) return;
        const order = btn.dataset.order;
        if (!CHANNEL_ORDERS.includes(order)) return;

        state.channelOrder = order;
        const activeFav = getActiveFavorite();
        if (activeFav) {
          activeFav.channelOrder = order;
        }
        saveState();
        refreshChannelOrderUI();
        refreshFavoritesUI();
        showToast(els.toastContainer, `Порядок каналов установлен: ${order}`, 'info', 2200);

        if (ble.isConnected && state.power && state.mode === 'static') {
          sendCurrentColor({ throttled: false });
        }
      });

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

      els.debugToggleBtn.addEventListener('click', () => setDebugOpen(!state.debugOpen));

      els.protocolSelect.addEventListener('change', () => {
        ble.setProtocolOverride(els.protocolSelect.value);
      });

      els.btnClearLog.addEventListener('click', () => {
        state.packetCount = 0;
        els.debugPacketBadge.textContent = '0 TX';
        els.logContainer.innerHTML =
          '<div class="debug-empty">Лог очищен. Отправьте команду для просмотра HEX-пакетов.</div>';
      });

      els.btnCopyLog.addEventListener('click', async () => {
        const lines = Array.from(els.logContainer.querySelectorAll('.log-row'))
          .map((row) => row.textContent.replace(/\s+/g, ' ').trim())
          .join('\n');
        if (!lines) {
          showToast(els.toastContainer, 'Лог пуст', 'info', 2000);
          return;
        }
        try {
          await navigator.clipboard.writeText(lines);
          showToast(els.toastContainer, 'Лог пакетов скопирован в буфер обмена', 'success');
        } catch {
          showToast(els.toastContainer, 'Не удалось скопировать лог', 'warn');
        }
      });

      els.manualHexForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!ble.isConnected) {
          showToast(els.toastContainer, 'Сначала подключите Bluetooth-контроллер', 'warn');
          return;
        }
        try {
          const bytes = parseHexString(els.manualHexInput.value);
          await ble.sendImmediate(bytes, 'MANUAL HEX');
          showToast(els.toastContainer, `Отправлено ${bytes.length} байт`, 'success', 2000);
        } catch (err) {
          showToast(els.toastContainer, err?.message || 'Ошибка отправки HEX', 'error');
        }
      });
    }

    const compat = checkWebBluetoothSupport();
    if (!compat.supported) {
      els.compatTitle.textContent = compat.title;
      els.compatMessage.textContent = compat.message;
      els.compatBanner.hidden = false;
      els.btnConnectQuick.disabled = true;
      els.btnConnectAll.disabled = true;
    }

    setupEvents();
    refreshPresetsUI();
    refreshEffectsUI();
    refreshChannelOrderUI();
    updateDynamicTheme();
    updateBleUI(ble.getSnapshot());
    updateTimerDisplay();
    setDebugOpen(state.debugOpen);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);

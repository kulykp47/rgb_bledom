/**
 * Main Application Entry Point
 * Works directly via file:// (<script defer>) and over HTTP/HTTPS.
 *
 * Coordinates state, localStorage persistence, BLE controller, ColorWheel,
 * LED Strip indicator, Presets, Two-Color Ping-Pong Dynamic Effect (with per-color
 * brightness interpolation), Calibration, Sleep Timer & Debug Console.
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});
  const {
    CHANNEL_ORDERS,
    PROFILES,
    buildPowerPacket,
    buildColorPacket,
    buildScaledColorPacket,
    buildBrightnessPacket,
    parseHexString,
    formatUuidLabel,
    scaleRgbByBrightness,
  } = ns.protocols;

  const { BleLedController, checkWebBluetoothSupport } = ns.ble;

  const {
    DEFAULT_PRESETS,
    ColorWheel,
    LedStripVisualizer,
    rgbToHex,
    hexToRgb,
    lerpRgb,
    renderPresets,
    renderFavoriteEffects,
    renderGattTree,
    appendLogEntry,
    showToast,
    formatCountdown,
  } = ns.ui;

  const STORAGE_KEY = 'rgb_bledom_settings_v1';
  const EFFECT_BLE_INTERVAL_MS = 80; // ~12.5 FPS atomic BLE updates (smooth & buffer-safe)

  /* ------------------------------------------------------------------------ */
  /* State & Persistence                                                      */
  /* ------------------------------------------------------------------------ */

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

  function loadSavedState() {
    const fallback = {
      rgb: { r: 255, g: 158, b: 44 },
      brightness: 85,
      speed: 55,
      channelOrder: 'RGB',
      effectColor1: { r: 255, g: 106, b: 0, brightness: 100 },
      effectColor2: { r: 0, g: 200, b: 255, brightness: 35 },
      favoriteEffects: [],
      presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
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
        effectColor1: sanitizeEffectSlot(parsed.effectColor1, fallback.effectColor1),
        effectColor2: sanitizeEffectSlot(parsed.effectColor2, fallback.effectColor2),
        favoriteEffects: sanitizeFavoriteEffects(
          parsed.favoriteEffects,
          fallback.effectColor1,
          fallback.effectColor2
        ),
        presets,
        debugOpen: Boolean(parsed.debugOpen),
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
      direction: wrapped < 0.5 ? 'Цвет 1 → Цвет 2' : 'Цвет 2 → Цвет 1',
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
      debugOpen: persisted.debugOpen,
      packetCount: 0,
      timerEndMs: null,
      timerIntervalId: null,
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
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            rgb: state.rgb,
            brightness: state.brightness,
            speed: state.speed,
            channelOrder: state.channelOrder,
            effectColor1: state.effectColor1,
            effectColor2: state.effectColor2,
            favoriteEffects: state.favoriteEffects,
            presets: state.presets,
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
    /* Dynamic Accent & Static Controls Sync                                  */
    /* ---------------------------------------------------------------------- */

    function applyAmbientOutput(rgb, brightnessPercent, isOn) {
      const docRoot = document.documentElement;
      const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
      const brightRatio = isOn ? Math.max(0.15, brightnessPercent / 100) : 0;

      docRoot.style.setProperty('--led-r', String(rgb.r));
      docRoot.style.setProperty('--led-g', String(rgb.g));
      docRoot.style.setProperty('--led-b', String(rgb.b));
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
      els.powerStateLabel.textContent = state.power ? 'Включено' : 'Выключено';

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
          els.stripModeLabel.textContent = 'Лента выключена';
        } else {
          els.stripModeLabel.textContent = `Статический цвет ${hex} · Яркость ${state.brightness}%`;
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
      els.btnEffectToggle.textContent = isRunning ? 'Остановить' : 'Запустить';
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
      els.speedValue.textContent = `${state.speed}% · ${cycleSec} сек`;

      if (!isRunning) {
        els.effectDirectionLabel.textContent =
          state.mode === 'effect' && !state.power ? 'Пауза (питание выкл)' : 'Остановлен';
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
      els.btnPresetEdit.textContent = state.presetEditMode ? 'Готово' : 'Перезаписать';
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
      els.effectDirectionLabel.textContent = sample.direction;
      els.effectLiveReadout.textContent = `${liveHex} · Яркость ${sample.brightness}%`;
      els.stripModeLabel.textContent = `Цикл ${hex1} (${state.effectColor1.brightness}%) ⇄ ${hex2} (${state.effectColor2.brightness}%) · ${liveHex} (${sample.brightness}%)`;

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
        els.statusText.textContent = 'Подключение...';
        els.statusMeta.textContent = 'Поиск сервисов GATT';
        statusPill?.setAttribute('data-state', 'connecting');
      } else if (snap.isConnected) {
        els.statusText.textContent = 'Подключено';
        const protoLabel = snap.needsManualCharacteristic
          ? 'Ручной выбор характеристики'
          : snap.profileMeta.shortLabel;
        els.statusMeta.textContent = `${snap.deviceName} · ${protoLabel}`;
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
          stopDualLoopTimers();
          sendPower(false, 'TIMER');
          updateDynamicTheme();
          refreshDualEffectControls();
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
          showToast(els.toastContainer, 'Введите корректный HEX-цвет (например #FF6A00)', 'warn');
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
        const label = slotKey === 'effectColor1' ? 'Цвет 1' : 'Цвет 2';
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
          snap.needsManualCharacteristic
            ? `Подключено к ${snap.deviceName} — выберите характеристику записи вручную`
            : `Подключено к ${snap.deviceName} (${snap.profileMeta.shortLabel})`,
          snap.needsManualCharacteristic ? 'warn' : 'success'
        );
      });

      ble.addEventListener('disconnected', (e) => {
        const { unexpected, deviceName, canReconnect } = e.detail;
        if (unexpected && canReconnect) {
          els.reconnectDeviceName.textContent = deviceName;
          els.reconnectBanner.hidden = false;
          showToast(els.toastContainer, `Соединение с «${deviceName}» прервано`, 'warn', 4500);
        } else if (!unexpected) {
          showToast(els.toastContainer, `Отключено от «${deviceName}»`, 'info');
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
          showToast(els.toastContainer, 'Введите корректный HEX-цвет (например #FF7A00)', 'warn');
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
          showToast(els.toastContainer, `Цвет ${hex} скопирован`, 'success', 2000);
        } catch {
          showToast(els.toastContainer, `Текущий цвет: ${hex}`, 'info', 2000);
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
            `Пресет «${preset.name}» обновлён на ${rgbToHex(state.rgb.r, state.rgb.g, state.rgb.b)}`,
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
        showToast(els.toastContainer, 'Пресеты сброшены к значениям по умолчанию', 'info');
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
        showToast(els.toastContainer, 'Цвет 1 и Цвет 2 поменяны местами', 'info', 2000);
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
        const name = rawName || `Эффект #${state.favoriteEffects.length + 1}`;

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
        showToast(els.toastContainer, `Эффект «${entry.name}» сохранён в избранное`, 'success');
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
          showToast(
            els.toastContainer,
            `Настройки «${fx.name}» загружены — можно отрегулировать и нажать «Запустить»`,
            'info',
            3200
          );
          return;
        }

        if (action === 'update') {
          fx.color1 = { ...state.effectColor1 };
          fx.color2 = { ...state.effectColor2 };
          fx.speed = state.speed;
          state.selectedFavoriteEffectId = fx.id;
          saveState();
          refreshFavoriteEffectsUI();
          showToast(els.toastContainer, `Эффект «${fx.name}» обновлён текущими настройками`, 'success');
          return;
        }

        if (action === 'delete') {
          state.favoriteEffects = state.favoriteEffects.filter((item) => item.id !== fxId);
          if (state.selectedFavoriteEffectId === fxId) {
            state.selectedFavoriteEffectId = null;
          }
          saveState();
          refreshFavoriteEffectsUI();
          showToast(els.toastContainer, `Эффект «${fx.name}» удалён из избранного`, 'info');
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
        showToast(els.toastContainer, `Порядок каналов установлен: ${order}`, 'info', 2200);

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

      // Debug Console
      els.debugToggleBtn.addEventListener('click', () => setDebugOpen(!state.debugOpen));

      els.protocolSelect.addEventListener('change', () => {
        ble.setProtocolOverride(els.protocolSelect.value);
        dualLoop.lastBleKey = '';
        if (state.mode === 'effect' && state.power) {
          prepareBleForDualEffect();
        }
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
    refreshChannelOrderUI();
    updateDynamicTheme();
    refreshDualEffectControls();
    refreshFavoriteEffectsUI();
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

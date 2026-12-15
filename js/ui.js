/**
 * UI Components, Canvas Color Wheel, Virtual LED Strip Visualizer & Render Helpers
 *
 * Works directly via file:// (<script defer>) and over HTTP/HTTPS.
 * Exposes API on globalThis.RgbBledom.ui
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});

  const tr = (key, params, fallback) => {
    if (ns.i18n && typeof ns.i18n.t === 'function') {
      return ns.i18n.t(key, params);
    }
    return fallback ?? key;
  };

  const DEFAULT_PRESETS = [
    { id: 'warm-white', name: 'Тёплый белый', r: 255, g: 214, b: 153 },
    { id: 'cool-white', name: 'Холодный белый', r: 224, g: 240, b: 255 },
    { id: 'red', name: 'Красный', r: 255, g: 42, b: 42 },
    { id: 'orange', name: 'Оранжевый', r: 255, g: 138, b: 0 },
    { id: 'green', name: 'Зелёный', r: 0, g: 230, b: 118 },
    { id: 'cyan', name: 'Голубой', r: 0, g: 212, b: 255 },
    { id: 'blue', name: 'Синий', r: 41, g: 98, b: 255 },
    { id: 'violet', name: 'Фиолетовый', r: 170, g: 0, b: 255 },
  ];

  const DEFAULT_PRESET_IDS = new Set(DEFAULT_PRESETS.map((p) => p.id));

  function getPresetDisplayName(preset) {
    if (!preset) return '';
    if (preset.id && DEFAULT_PRESET_IDS.has(preset.id)) {
      return tr(`preset.${preset.id}`, null, preset.name);
    }
    return preset.name || '';
  }

  /* ------------------------------------------------------------------------ */
  /* Color Conversion Utilities                                               */
  /* ------------------------------------------------------------------------ */

  function rgbToHex(r, g, b) {
    const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
  }

  function hexToRgb(hex) {
    const cleaned = String(hex || '').trim().replace(/^#/, '');
    let full = cleaned;
    if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
      full = cleaned
        .split('')
        .map((c) => c + c)
        .join('');
    }
    if (!/^[0-9a-fA-F]{6}$/.test(full)) {
      return null;
    }
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
    };
  }

  function hsvToRgb(h, s, v) {
    const hue = ((h % 360) + 360) % 360;
    const c = v * s;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = v - c;

    let r1 = 0;
    let g1 = 0;
    let b1 = 0;

    if (hue < 60) [r1, g1, b1] = [c, x, 0];
    else if (hue < 120) [r1, g1, b1] = [x, c, 0];
    else if (hue < 180) [r1, g1, b1] = [0, c, x];
    else if (hue < 240) [r1, g1, b1] = [0, x, c];
    else if (hue < 300) [r1, g1, b1] = [x, 0, c];
    else [r1, g1, b1] = [c, 0, x];

    return {
      r: Math.round((r1 + m) * 255),
      g: Math.round((g1 + m) * 255),
      b: Math.round((b1 + m) * 255),
    };
  }

  function rgbToHsv(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;

    let h = 0;
    if (delta !== 0) {
      if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
      else if (max === gn) h = 60 * ((bn - rn) / delta + 2);
      else h = 60 * ((rn - gn) / delta + 4);
    }
    if (h < 0) h += 360;

    const s = max === 0 ? 0 : delta / max;
    const v = max;
    return { h, s, v };
  }

  function lerpRgb(c1, c2, t) {
    return {
      r: Math.round(c1.r + (c2.r - c1.r) * t),
      g: Math.round(c1.g + (c2.g - c1.g) * t),
      b: Math.round(c1.b + (c2.b - c1.b) * t),
    };
  }

  function getRelativeLuminance(r, g, b) {
    const toLinear = (c) => {
      const s = Math.max(0, Math.min(255, c)) / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  }

  /**
   * Compute a contrast-safe accent RGB for light theme UI text & solid buttons
   * while preserving the hue of the currently selected LED color.
   */
  function computeContrastAccentRgb(r, g, b) {
    const { h, s, v } = rgbToHsv(r, g, b);
    if (s < 0.14 || v < 0.08) {
      // Near-white or near-black: use crisp slate so buttons & links stay high-contrast
      return { r: 51, g: 65, b: 85 };
    }

    const boostedSat = Math.min(1, Math.max(s, 0.72));
    let low = 0.12;
    let high = Math.max(0.25, v);
    let candidate = hsvToRgb(h, boostedSat, high);

    if (getRelativeLuminance(candidate.r, candidate.g, candidate.b) <= 0.175) {
      return candidate;
    }

    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2;
      const sample = hsvToRgb(h, boostedSat, mid);
      if (getRelativeLuminance(sample.r, sample.g, sample.b) > 0.175) {
        high = mid;
      } else {
        low = mid;
        candidate = sample;
      }
    }
    return candidate;
  }

  /* ------------------------------------------------------------------------ */
  /* Interactive Canvas Color Wheel                                           */
  /* ------------------------------------------------------------------------ */

  class ColorWheel {
    constructor(canvas, { onInput, onChange } = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onInput = onInput || (() => {});
      this.onChange = onChange || (() => {});

      this.hue = 36;
      this.sat = 0.82;
      this.isDragging = false;

      this.size = 260;
      this.padding = 16;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);

      this._wheelCache = null;
      this._setupEvents();
      this.resize();

      if (typeof ResizeObserver !== 'undefined' && canvas.parentElement) {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(canvas.parentElement);
      }
    }

    resize() {
      const parent = this.canvas.parentElement;
      const available = parent ? Math.min(parent.clientWidth || 260, 290) : 260;
      const cssSize = Math.max(200, Math.round(available));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      if (cssSize === this.size && dpr === this.dpr && this._wheelCache) {
        return;
      }

      this.size = cssSize;
      this.dpr = dpr;
      this.canvas.width = Math.round(cssSize * dpr);
      this.canvas.height = Math.round(cssSize * dpr);
      this.canvas.style.width = `${cssSize}px`;
      this.canvas.style.height = `${cssSize}px`;

      this._buildWheelCache();
      this.render();
    }

    get radius() {
      return this.size / 2 - this.padding;
    }

    get center() {
      return this.size / 2;
    }

    _buildWheelCache() {
      const pxSize = Math.round(this.size * this.dpr);
      const offscreen = document.createElement('canvas');
      offscreen.width = pxSize;
      offscreen.height = pxSize;
      const octx = offscreen.getContext('2d');

      const cx = pxSize / 2;
      const cy = pxSize / 2;
      const r = this.radius * this.dpr;
      const img = octx.createImageData(pxSize, pxSize);
      const data = img.data;

      for (let y = 0; y < pxSize; y++) {
        const dy = y - cy;
        for (let x = 0; x < pxSize; x++) {
          const dx = x - cx;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist <= r + 1) {
            const sat = Math.min(1, dist / r);
            let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
            if (angle < 0) angle += 360;
            const { r: cr, g: cg, b: cb } = hsvToRgb(angle, sat, 1);

            const alpha = dist > r ? Math.max(0, 1 - (dist - r)) : 1;
            const idx = (y * pxSize + x) * 4;
            data[idx] = cr;
            data[idx + 1] = cg;
            data[idx + 2] = cb;
            data[idx + 3] = Math.round(alpha * 255);
          }
        }
      }

      octx.putImageData(img, 0, 0);
      this._wheelCache = offscreen;
    }

    setRgb(r, g, b) {
      const { h, s } = rgbToHsv(r, g, b);
      if (s > 0.005) {
        this.hue = h;
      }
      this.sat = s;
      this.render();
    }

    _setupEvents() {
      const handlePointer = (e, isFinal = false) => {
        const rect = this.canvas.getBoundingClientRect();
        const x = e.clientX - rect.left - this.center;
        const y = e.clientY - rect.top - this.center;
        const dist = Math.sqrt(x * x + y * y);
        const clampedDist = Math.min(dist, this.radius);

        let angle = (Math.atan2(y, x) * 180) / Math.PI;
        if (angle < 0) angle += 360;

        this.hue = angle;
        this.sat = this.radius > 0 ? clampedDist / this.radius : 0;

        const rgb = hsvToRgb(this.hue, this.sat, 1);
        this.render();

        this.onInput(rgb);
        if (isFinal) {
          this.onChange(rgb);
        }
      };

      this.canvas.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.isDragging = true;
        this.canvas.setPointerCapture(e.pointerId);
        handlePointer(e, false);
      });

      this.canvas.addEventListener('pointermove', (e) => {
        if (!this.isDragging) return;
        e.preventDefault();
        handlePointer(e, false);
      });

      const endDrag = (e) => {
        if (!this.isDragging) return;
        this.isDragging = false;
        if (this.canvas.hasPointerCapture?.(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
        handlePointer(e, true);
      };

      this.canvas.addEventListener('pointerup', endDrag);
      this.canvas.addEventListener('pointercancel', endDrag);
    }

    render() {
      const ctx = this.ctx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

      if (this._wheelCache) {
        ctx.drawImage(this._wheelCache, 0, 0);
      }

      ctx.scale(this.dpr, this.dpr);

      const isLightTheme =
        typeof document !== 'undefined' &&
        document.documentElement?.dataset?.resolvedTheme === 'light';

      ctx.beginPath();
      ctx.arc(this.center, this.center, this.radius + 0.5, 0, Math.PI * 2);
      ctx.strokeStyle = isLightTheme ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const rad = (this.hue * Math.PI) / 180;
      const tx = this.center + Math.cos(rad) * this.sat * this.radius;
      const ty = this.center + Math.sin(rad) * this.sat * this.radius;
      const { r, g, b } = hsvToRgb(this.hue, this.sat, 1);

      const thumbR = this.isDragging ? 15 : 12.5;

      ctx.save();
      ctx.shadowColor = isLightTheme ? 'rgba(15, 23, 42, 0.32)' : 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 2;

      ctx.beginPath();
      ctx.arc(tx, ty, thumbR, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(tx, ty, thumbR - 3, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(tx, ty, thumbR - 3, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Virtual LED Strip Visualizer                                             */
  /* ------------------------------------------------------------------------ */

  class LedStripVisualizer {
    constructor(container, diodeCount = 24) {
      this.container = container;
      this.diodeCount = diodeCount;
      this.diodes = [];
      this._initDom();
    }

    _initDom() {
      this.container.innerHTML = '';
      const frag = document.createDocumentFragment();
      for (let i = 0; i < this.diodeCount; i++) {
        const node = document.createElement('span');
        node.className = 'led-diode';
        this.diodes.push(node);
        frag.appendChild(node);
      }
      this.container.appendChild(frag);
    }

    update({ power, rgb, brightness }) {
      this.setOutput(rgb, brightness, power);
    }

    setOutput(rgb, brightnessPercent, isOn = true) {
      const level = isOn ? Math.max(0, Math.min(1, Number(brightnessPercent) / 100)) : 0;
      const lit = isOn && level > 0.005;

      this.container.style.setProperty('--strip-r', String(rgb.r));
      this.container.style.setProperty('--strip-g', String(rgb.g));
      this.container.style.setProperty('--strip-b', String(rgb.b));
      this.container.style.setProperty('--strip-level', level.toFixed(3));
      this.container.classList.toggle('is-off', !lit);

      const coreColor = lit
        ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.22 + level * 0.78).toFixed(2)})`
        : 'rgba(255,255,255,0.06)';
      const glowColor = lit
        ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(level * 0.76).toFixed(2)})`
        : 'transparent';
      const glowRadius = Math.round(5 + level * 16);

      for (let i = 0; i < this.diodes.length; i++) {
        const d = this.diodes[i];
        d.style.backgroundColor = coreColor;
        d.style.boxShadow = lit ? `0 0 ${glowRadius}px ${glowColor}` : 'none';
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Rendering Helpers                                                        */
  /* ------------------------------------------------------------------------ */

  function renderPresets(container, presets, currentHex, isEditMode) {
    container.innerHTML = '';
    container.classList.toggle('is-edit-mode', isEditMode);

    const saveBadgeLabel = tr('light.presetSaveBadge', null, 'Save');
    const frag = document.createDocumentFragment();
    presets.forEach((preset, idx) => {
      const hex = rgbToHex(preset.r, preset.g, preset.b);
      const isActive = !isEditMode && hex === currentHex;
      const displayName = getPresetDisplayName(preset);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-chip${isActive ? ' is-active' : ''}`;
      btn.dataset.presetIndex = String(idx);
      btn.title = isEditMode
        ? tr('light.presetOverwriteTitle', { name: displayName }, `Overwrite "${displayName}"`)
        : `${displayName} (${hex})`;
      btn.setAttribute('aria-label', btn.title);

      btn.innerHTML = `
        <span class="preset-swatch" style="--swatch-color: ${hex};"></span>
        <span class="preset-label">${escapeHtml(displayName)}</span>
        ${isEditMode ? `<span class="preset-save-badge">${escapeHtml(saveBadgeLabel)}</span>` : ''}
      `;

      frag.appendChild(btn);
    });

    container.appendChild(frag);
  }

  function scaleForSwatch(c) {
    const f = Math.max(0.15, Math.min(1, (c.brightness ?? 100) / 100));
    return `rgb(${Math.round(c.r * f)}, ${Math.round(c.g * f)}, ${Math.round(c.b * f)})`;
  }

  function renderFavoriteEffects(container, favorites, activeId) {
    container.innerHTML = '';

    if (!favorites || favorites.length === 0) {
      const emptyMsg = tr(
        'effects.favEmpty',
        null,
        'Click "★ Save Favorite" to save the current color pair, brightness levels, and speed.'
      );
      container.innerHTML = `<div class="saved-effects-empty">${escapeHtml(emptyMsg)}</div>`;
      return;
    }

    const frag = document.createDocumentFragment();

    for (const fx of favorites) {
      const hex1 = rgbToHex(fx.color1.r, fx.color1.g, fx.color1.b);
      const hex2 = rgbToHex(fx.color2.r, fx.color2.g, fx.color2.b);
      const isSelected = activeId === fx.id;

      const card = document.createElement('div');
      card.className = `saved-effect-card${isSelected ? ' is-selected' : ''}`;
      card.dataset.favEffectId = fx.id;

      const grad = `linear-gradient(90deg, ${scaleForSwatch(fx.color1)} 0%, ${scaleForSwatch(fx.color2)} 100%)`;
      const loadTitle = tr('effects.favLoadTitle', { name: fx.name }, fx.name);
      const updateTitle = tr('effects.favUpdateTitle', { name: fx.name }, fx.name);
      const updateAria = tr('effects.favUpdateAria', { name: fx.name }, fx.name);
      const deleteTitle = tr('effects.favDeleteTitle', { name: fx.name }, fx.name);
      const deleteAria = tr('effects.favDeleteAria', { name: fx.name }, fx.name);

      card.innerHTML = `
        <button
          type="button"
          class="saved-effect-load"
          data-fav-fx-action="load"
          title="${escapeHtml(loadTitle)}"
        >
          <span class="saved-effect-gradient" style="background:${grad};" aria-hidden="true"></span>
          <span class="saved-effect-info">
            <span class="saved-effect-name">${escapeHtml(fx.name)}</span>
            <code class="saved-effect-spec">${hex1} (${fx.color1.brightness}%) ⇄ ${hex2} (${fx.color2.brightness}%) · ${fx.speed}%</code>
          </span>
        </button>
        <div class="saved-effect-actions">
          <button
            type="button"
            class="saved-effect-icon-btn"
            data-fav-fx-action="update"
            title="${escapeHtml(updateTitle)}"
            aria-label="${escapeHtml(updateAria)}"
          >↻</button>
          <button
            type="button"
            class="saved-effect-icon-btn is-danger"
            data-fav-fx-action="delete"
            title="${escapeHtml(deleteTitle)}"
            aria-label="${escapeHtml(deleteAria)}"
          >×</button>
        </div>
      `;

      frag.appendChild(card);
    }

    container.appendChild(frag);
  }

  function isLedControllerName(name, prefixes) {
    if (!name) return false;
    const upper = String(name).trim().toUpperCase();
    return prefixes.some((prefix) => upper.startsWith(String(prefix).toUpperCase()));
  }

  function renderBleDeviceList(container, devices, { filterMode = 'quick', prefixes = [], onSelect } = {}) {
    container.innerHTML = '';

    const list = Array.isArray(devices) ? devices : [];
    const matched = list.filter((d) => isLedControllerName(d.deviceName, prefixes));
    const visible = filterMode === 'quick' ? matched : list;

    if (visible.length === 0) {
      const hiddenCount = filterMode === 'quick' ? list.length : 0;
      const hint =
        hiddenCount > 0
          ? tr(
              'blePicker.emptyHidden',
              { count: hiddenCount },
              `No LED controllers found yet, but ${hiddenCount} other BLE devices are nearby.`
            )
          : tr(
              'blePicker.emptyScanning',
              null,
              'Scanning for nearby Bluetooth devices...'
            );
      container.innerHTML = `<div class="ble-picker-empty">${escapeHtml(hint)}</div>`;
      return;
    }

    const sorted = [...visible].sort((a, b) => {
      const aLed = isLedControllerName(a.deviceName, prefixes) ? 1 : 0;
      const bLed = isLedControllerName(b.deviceName, prefixes) ? 1 : 0;
      if (aLed !== bLed) return bLed - aLed;
      const aHasName = a.deviceName ? 1 : 0;
      const bHasName = b.deviceName ? 1 : 0;
      if (aHasName !== bHasName) return bHasName - aHasName;
      return String(a.deviceName || a.deviceId).localeCompare(String(b.deviceName || b.deviceId));
    });

    const unnamedLabel = tr('blePicker.unnamed', null, 'Unnamed BLE Device');
    const selectLabel = tr('blePicker.select', null, 'Select');

    const frag = document.createDocumentFragment();
    for (const dev of sorted) {
      const isLed = isLedControllerName(dev.deviceName, prefixes);
      const displayName = dev.deviceName?.trim() || unnamedLabel;
      const shortId = String(dev.deviceId || '').slice(0, 24);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ble-device-item${isLed ? ' is-led' : ''}`;
      btn.innerHTML = `
        <span class="ble-device-icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path d="M7 7L17 17L12 22V2L17 7L7 17" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
        <span class="ble-device-info">
          <span class="ble-device-name-row">
            <span class="ble-device-name">${escapeHtml(displayName)}</span>
            ${isLed ? '<span class="ble-device-badge">LED</span>' : ''}
          </span>
          <code class="ble-device-id">${escapeHtml(shortId)}</code>
        </span>
        <span class="ble-device-action">${escapeHtml(selectLabel)}</span>
      `;
      btn.addEventListener('click', () => {
        if (typeof onSelect === 'function') {
          onSelect(dev);
        }
      });
      frag.appendChild(btn);
    }

    container.appendChild(frag);
  }

  function showToast(container, message, type = 'info', durationMs = 3400) {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', 'status');
    toast.textContent = message;

    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));

    setTimeout(() => {
      toast.classList.remove('is-visible');
      toast.addEventListener('transitionend', () => toast.remove(), { once: true });
      setTimeout(() => toast.remove(), 400);
    }, durationMs);
  }

  function formatCountdown(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  ns.ui = {
    DEFAULT_PRESETS,
    getPresetDisplayName,
    rgbToHex,
    hexToRgb,
    hsvToRgb,
    rgbToHsv,
    lerpRgb,
    computeContrastAccentRgb,
    ColorWheel,
    LedStripVisualizer,
    renderPresets,
    renderFavoriteEffects,
    renderBleDeviceList,
    showToast,
    formatCountdown,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

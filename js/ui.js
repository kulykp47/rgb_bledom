/**
 * UI Components, Canvas Color Wheel, Virtual LED Strip Visualizer & Render Helpers
 *
 * Works directly via file:// (<script defer>) and over HTTP/HTTPS.
 * Exposes API on globalThis.RgbBledom.ui
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});
  const { formatUuidLabel } = ns.protocols;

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

      ctx.beginPath();
      ctx.arc(this.center, this.center, this.radius + 0.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const rad = (this.hue * Math.PI) / 180;
      const tx = this.center + Math.cos(rad) * this.sat * this.radius;
      const ty = this.center + Math.sin(rad) * this.sat * this.radius;
      const { r, g, b } = hsvToRgb(this.hue, this.sat, 1);

      const thumbR = this.isDragging ? 15 : 12.5;

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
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
      this._rafId = null;
      this._state = {
        power: true,
        rgb: { r: 255, g: 158, b: 44 },
        brightness: 85,
        mode: 'static',
        effect: null,
        speed: 55,
      };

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

    update(nextState) {
      this._state = { ...this._state, ...nextState };

      const shouldAnimate =
        this._state.power && this._state.mode === 'effect' && Boolean(this._state.effect);

      if (shouldAnimate) {
        if (!this._rafId) {
          this._loop = this._animate.bind(this);
          this._rafId = requestAnimationFrame(this._loop);
        }
      } else {
        if (this._rafId) {
          cancelAnimationFrame(this._rafId);
          this._rafId = null;
        }
        this._applyColorToStrip(this._state.rgb, this._state.power ? this._state.brightness / 100 : 0);
      }
    }

    _animate(timestamp) {
      const { effect, speed, brightness, power, mode } = this._state;
      if (!power || mode !== 'effect' || !effect) {
        this._rafId = null;
        return;
      }

      const sim = effect.sim;
      const palette = sim.colors.map((hex) => hexToRgb(hex) || { r: 255, g: 255, b: 255 });
      const speedFactor = 0.25 + (speed / 100) * 2.4;
      const t = (timestamp / 1000) * speedFactor;
      const baseLevel = Math.max(0.12, brightness / 100);

      let color = palette[0];
      let level = baseLevel;

      if (sim.type === 'fade') {
        const total = palette.length;
        const pos = (t * 0.65) % total;
        const idx = Math.floor(pos);
        const nextIdx = (idx + 1) % total;
        const frac = pos - idx;
        color = lerpRgb(palette[idx], palette[nextIdx], frac);
      } else if (sim.type === 'jump') {
        const idx = Math.floor(t * 1.15) % palette.length;
        color = palette[idx];
      } else if (sim.type === 'pulse') {
        const wave = 0.5 - 0.5 * Math.cos(t * Math.PI * 1.3);
        level = baseLevel * (0.08 + 0.92 * wave);
        color = palette[0];
      } else if (sim.type === 'strobe') {
        const cycle = (t * 2.6) % 1;
        const isLit = cycle < 0.35;
        const idx = Math.floor(t * 2.6) % palette.length;
        color = palette[idx];
        level = isLit ? baseLevel : 0.03;
      }

      this._applyColorToStrip(color, level);
      this._rafId = requestAnimationFrame(this._loop);
    }

    _applyColorToStrip(rgb, level) {
      const lit = level > 0.01;
      const clamped = Math.max(0, Math.min(1, level));

      this.container.style.setProperty('--strip-r', String(rgb.r));
      this.container.style.setProperty('--strip-g', String(rgb.g));
      this.container.style.setProperty('--strip-b', String(rgb.b));
      this.container.style.setProperty('--strip-level', clamped.toFixed(3));
      this.container.classList.toggle('is-off', !lit);

      const coreColor = lit
        ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.35 + clamped * 0.65).toFixed(2)})`
        : 'rgba(255,255,255,0.06)';
      const glowColor = lit
        ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(clamped * 0.72).toFixed(2)})`
        : 'transparent';

      for (let i = 0; i < this.diodes.length; i++) {
        const d = this.diodes[i];
        d.style.backgroundColor = coreColor;
        d.style.boxShadow = lit ? `0 0 ${Math.round(8 + clamped * 14)}px ${glowColor}` : 'none';
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Rendering Helpers                                                        */
  /* ------------------------------------------------------------------------ */

  function renderPresets(container, presets, currentHex, isEditMode) {
    container.innerHTML = '';
    container.classList.toggle('is-edit-mode', isEditMode);

    const frag = document.createDocumentFragment();
    presets.forEach((preset, idx) => {
      const hex = rgbToHex(preset.r, preset.g, preset.b);
      const isActive = !isEditMode && hex === currentHex;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-chip${isActive ? ' is-active' : ''}`;
      btn.dataset.presetIndex = String(idx);
      btn.title = isEditMode
        ? `Перезаписать пресет «${preset.name}» текущим цветом`
        : `${preset.name} (${hex})`;
      btn.setAttribute('aria-label', btn.title);

      btn.innerHTML = `
        <span class="preset-swatch" style="--swatch-color: ${hex};"></span>
        <span class="preset-label">${escapeHtml(preset.name)}</span>
        ${isEditMode ? '<span class="preset-save-badge">Записать</span>' : ''}
      `;

      frag.appendChild(btn);
    });

    container.appendChild(frag);
  }

  const CATEGORY_LABELS = {
    smooth: 'Перелив',
    pulse: 'Пульсация',
    strobe: 'Стробоскоп',
    jump: 'Смена',
  };

  function renderEffects(container, effects, activeEffectId, isEffectMode) {
    container.innerHTML = '';
    const frag = document.createDocumentFragment();

    for (const fx of effects) {
      const isActive = isEffectMode && activeEffectId === fx.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `effect-card${isActive ? ' is-active' : ''}`;
      btn.dataset.effectId = fx.id;

      const dots = fx.sim.colors
        .slice(0, 4)
        .map((c) => `<span class="effect-dot" style="background:${c}"></span>`)
        .join('');

      btn.innerHTML = `
        <div class="effect-card-top">
          <span class="effect-dots" aria-hidden="true">${dots}</span>
          <span class="effect-tag">${CATEGORY_LABELS[fx.category] || fx.category}</span>
        </div>
        <span class="effect-name">${escapeHtml(fx.name)}</span>
      `;

      frag.appendChild(btn);
    }

    container.appendChild(frag);
  }

  function normalizeMac(input) {
    const raw = String(input || '').trim();
    if (!raw) {
      return { valid: true, empty: true, isFull: false, formatted: '' };
    }
    const hex = raw.replace(/[:\-\s.]/g, '').toUpperCase();
    if (!/^[0-9A-F]{4,12}$/.test(hex) || hex.length % 2 !== 0) {
      return { valid: false, empty: false, isFull: false, formatted: raw };
    }
    const formatted = hex.match(/.{2}/g).join(':');
    return { valid: true, empty: false, isFull: hex.length === 12, formatted };
  }

  function renderFavorites(container, favorites, activeFavoriteId, { isConnected, isConnecting, btSupported }) {
    container.innerHTML = '';

    if (!favorites || favorites.length === 0) {
      container.innerHTML =
        '<div class="favorites-empty">Пока нет избранных лент. Подключите контроллер и нажмите «В избранное» или добавьте ленту по MAC-адресу вручную.</div>';
      return;
    }

    const frag = document.createDocumentFragment();

    for (const fav of favorites) {
      const isActive = Boolean(isConnected && activeFavoriteId === fav.id);
      const card = document.createElement('div');
      card.className = `favorite-card${isActive ? ' is-active' : ''}`;
      card.dataset.favoriteId = fav.id;

      const metaParts = [];
      if (fav.bleName) metaParts.push(fav.bleName);
      if (fav.channelOrder && fav.channelOrder !== 'RGB') metaParts.push(fav.channelOrder);

      const metaHtml = metaParts.length
        ? `<span class="favorite-ble-name">${escapeHtml(metaParts.join(' · '))}</span>`
        : '<span class="favorite-ble-name is-unbound">Привяжется при подключении</span>';

      let idBadgeHtml = '<code class="favorite-mac is-empty">Не привязана</code>';
      if (fav.mac) {
        idBadgeHtml = `<code class="favorite-mac">${escapeHtml(fav.mac)}</code>`;
      } else if (fav.deviceId) {
        const shortId = fav.deviceId.length > 14 ? `${fav.deviceId.slice(0, 12)}…` : fav.deviceId;
        idBadgeHtml = `<code class="favorite-mac" title="Уникальный ID Web Bluetooth: ${escapeHtml(fav.deviceId)}">ID: ${escapeHtml(shortId)}</code>`;
      }

      card.innerHTML = `
        <div class="favorite-card-top">
          <div class="favorite-title-wrap">
            <span class="favorite-dot${isActive ? ' is-online' : ''}" aria-hidden="true"></span>
            <strong class="favorite-name">${escapeHtml(fav.name)}</strong>
          </div>
          ${isActive ? '<span class="favorite-live-badge">Подключено</span>' : ''}
        </div>
        <div class="favorite-meta">
          ${idBadgeHtml}
          ${metaHtml}
        </div>
        <div class="favorite-actions">
          <button
            type="button"
            class="btn ${isActive ? 'btn-secondary' : 'btn-primary'} btn-sm"
            data-fav-action="connect"
            ${isActive || isConnecting || !btSupported ? 'disabled' : ''}
          >
            ${isActive ? 'Активна' : 'Подключить'}
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            data-fav-action="edit"
            title="Изменить название и MAC-адрес"
          >
            Изменить
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-ghost-danger"
            data-fav-action="delete"
            title="Удалить из избранного"
            aria-label="Удалить ${escapeHtml(fav.name)}"
          >
            Удалить
          </button>
        </div>
      `;

      frag.appendChild(card);
    }

    container.appendChild(frag);
  }

  function renderGattTree(container, servicesTree, activeCharUuid, onSelectChar) {
    container.innerHTML = '';

    if (!servicesTree || servicesTree.length === 0) {
      container.innerHTML =
        '<div class="debug-empty">Подключите Bluetooth-контроллер, чтобы увидеть дерево GATT-сервисов и характеристик.</div>';
      return;
    }

    const frag = document.createDocumentFragment();

    for (const svc of servicesTree) {
      const svcEl = document.createElement('div');
      svcEl.className = 'gatt-service';

      const header = document.createElement('div');
      header.className = 'gatt-service-header';
      header.innerHTML = `
        <span class="gatt-kind">SERVICE</span>
        <code class="gatt-uuid-short">${escapeHtml(formatUuidLabel(svc.uuid))}</code>
        <code class="gatt-uuid-full">${escapeHtml(svc.uuid)}</code>
      `;
      svcEl.appendChild(header);

      const list = document.createElement('div');
      list.className = 'gatt-char-list';

      if (svc.characteristics.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'gatt-char-empty';
        empty.textContent = 'Нет доступных характеристик';
        list.appendChild(empty);
      }

      for (const ch of svc.characteristics) {
        const writable = ch.properties.write || ch.properties.writeWithoutResponse;
        const isSelected = activeCharUuid === ch.uuid;

        const row = document.createElement('div');
        row.className = `gatt-char${writable ? ' is-writable' : ''}${isSelected ? ' is-selected' : ''}`;

        const propBadges = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate']
          .filter((p) => ch.properties[p])
          .map((p) => {
            const shortName = p === 'writeWithoutResponse' ? 'writeNoResp' : p;
            return `<span class="prop-badge prop-${p}">${shortName}</span>`;
          })
          .join('');

        row.innerHTML = `
          <div class="gatt-char-main">
            <code class="gatt-uuid-short">${escapeHtml(formatUuidLabel(ch.uuid))}</code>
            <div class="gatt-props">${propBadges || '<span class="prop-badge">none</span>'}</div>
          </div>
          <div class="gatt-char-actions">
            ${
              writable
                ? `<button type="button" class="btn-mini${isSelected ? ' is-active' : ''}" data-select-char>
                     ${isSelected ? 'Активна (TX)' : 'Выбрать для записи'}
                   </button>`
                : '<span class="gatt-ro-hint">только чтение</span>'
            }
          </div>
        `;

        const selectBtn = row.querySelector('[data-select-char]');
        if (selectBtn) {
          selectBtn.addEventListener('click', () => onSelectChar(svc.uuid, ch.uuid));
        }

        list.appendChild(row);
      }

      svcEl.appendChild(list);
      frag.appendChild(svcEl);
    }

    container.appendChild(frag);
  }

  function appendLogEntry(container, entry, maxEntries = 120) {
    const placeholder = container.querySelector('.debug-empty');
    if (placeholder) placeholder.remove();

    const row = document.createElement('div');
    row.className = `log-row log-${entry.level || 'sys'}`;

    const ts = formatTimestamp(entry.timestamp || new Date());
    const badge = (entry.level || 'sys').toUpperCase();

    let detailHtml = `<span class="log-msg">${escapeHtml(entry.message || '')}</span>`;
    if (entry.hex) {
      const metaBits = [entry.charUuid, entry.method, entry.profile].filter(Boolean).join(' • ');
      detailHtml += ` <code class="log-hex">${escapeHtml(entry.hex)}</code>`;
      if (metaBits) {
        detailHtml += ` <span class="log-meta">(${escapeHtml(metaBits)})</span>`;
      }
    }

    row.innerHTML = `
      <span class="log-time">${ts}</span>
      <span class="log-badge">${badge}</span>
      <span class="log-body">${detailHtml}</span>
    `;

    container.appendChild(row);

    while (container.children.length > maxEntries) {
      container.removeChild(container.firstChild);
    }

    container.scrollTop = container.scrollHeight;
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

  function formatTimestamp(date) {
    const d = date instanceof Date ? date : new Date(date);
    const pad2 = (n) => String(n).padStart(2, '0');
    const pad3 = (n) => String(n).padStart(3, '0');
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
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
    rgbToHex,
    hexToRgb,
    hsvToRgb,
    rgbToHsv,
    ColorWheel,
    LedStripVisualizer,
    renderPresets,
    renderEffects,
    normalizeMac,
    renderFavorites,
    renderGattTree,
    appendLogEntry,
    showToast,
    formatCountdown,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

/**
 * BLE LED Protocol Layer
 *
 * Works both directly via file:// (<script defer>) and over HTTP/HTTPS.
 * Exposes API on globalThis.RgbBledom.protocols
 *
 * Supports:
 *  - Profile A: LEDBLE / Triones (Services 0xffd5 / 0xffe5, Chars 0xffd9 / 0xffe9)
 *  - Profile B: ELK-BLEDOM       (Service 0xfff0, Char 0xfff3)
 *  - Channel order remapping: RGB, RBG, GRB, GBR, BRG, BGR
 *  - HEX utilities & UUID normalization
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});

  const QUICK_SCAN_NAME_PREFIXES = [
    'LEDBLE',
    'Triones',
    'ELK-BLEDOM',
    'MELK',
    'QHM',
    'LED',
  ];

  const SERVICE_UUID_16 = [0xffe5, 0xffd5, 0xfff0, 0xffe0, 0xae00, 0x180a, 0x1800];

  const SERVICE_UUID_128 = [
    '0000ffe5-0000-1000-8000-00805f9b34fb',
    '0000ffd5-0000-1000-8000-00805f9b34fb',
    '0000fff0-0000-1000-8000-00805f9b34fb',
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '0000ae00-0000-1000-8000-00805f9b34fb',
    '0000180a-0000-1000-8000-00805f9b34fb',
    '00001800-0000-1000-8000-00805f9b34fb',
  ];

  /**
   * Combined list of 16-bit and full 128-bit UUIDs passed to
   * navigator.bluetooth.requestDevice({ optionalServices }).
   */
  const OPTIONAL_SERVICES = [...SERVICE_UUID_16, ...SERVICE_UUID_128];

  const CHANNEL_ORDERS = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];

  const PROFILES = {
    TRIONES: 'triones',
    ELK_BLEDOM: 'elk-bledom',
    MANUAL: 'manual',
  };

  const PROFILE_META = {
    [PROFILES.TRIONES]: {
      id: PROFILES.TRIONES,
      label: 'Профиль A — LEDBLE / Triones',
      shortLabel: 'LEDBLE / Triones',
      serviceUuids: ['ffd5', 'ffe5'],
      writeCharUuids: ['ffd9', 'ffe9'],
      supportsHardwareBrightness: false,
      supportsSeparateSpeed: false,
    },
    [PROFILES.ELK_BLEDOM]: {
      id: PROFILES.ELK_BLEDOM,
      label: 'Профиль B — ELK-BLEDOM',
      shortLabel: 'ELK-BLEDOM',
      serviceUuids: ['fff0'],
      writeCharUuids: ['fff3'],
      supportsHardwareBrightness: true,
      supportsSeparateSpeed: true,
    },
    [PROFILES.MANUAL]: {
      id: PROFILES.MANUAL,
      label: 'Ручной режим (отладка)',
      shortLabel: 'Ручной выбор',
      serviceUuids: [],
      writeCharUuids: [],
      supportsHardwareBrightness: false,
      supportsSeparateSpeed: false,
    },
  };

  /**
   * Unified built-in dynamic effects mapped to both Profile A (0x25..0x38)
   * and Profile B (0x87..0x9C) opcodes, plus metadata for the virtual LED simulator.
   */
  const EFFECTS = [
    {
      id: 'rainbow-fade',
      name: '7-цветный плавный перелив',
      category: 'smooth',
      trionesMode: 0x25,
      elkMode: 0x8a,
      sim: { type: 'fade', colors: ['#ff2a2a', '#ff8c00', '#ffee00', '#00e676', '#00d4ff', '#2962ff', '#aa00ff'] },
    },
    {
      id: 'rgb-jump',
      name: '7-цветная резкая смена',
      category: 'jump',
      trionesMode: 0x38,
      elkMode: 0x88,
      sim: { type: 'jump', colors: ['#ff2a2a', '#00e676', '#2962ff', '#ffee00', '#00d4ff', '#aa00ff', '#ffffff'] },
    },
    {
      id: 'seven-strobe',
      name: '7-цветный стробоскоп',
      category: 'strobe',
      trionesMode: 0x30,
      elkMode: 0x95,
      sim: { type: 'strobe', colors: ['#ff2a2a', '#00e676', '#2962ff', '#ffee00', '#00d4ff', '#aa00ff', '#ffffff'] },
    },
    {
      id: 'rg-fade',
      name: 'Красно-зелёный перелив',
      category: 'smooth',
      trionesMode: 0x2d,
      elkMode: 0x92,
      sim: { type: 'fade', colors: ['#ff2a2a', '#00e676'] },
    },
    {
      id: 'rb-fade',
      name: 'Красно-синий перелив',
      category: 'smooth',
      trionesMode: 0x2e,
      elkMode: 0x93,
      sim: { type: 'fade', colors: ['#ff2a2a', '#2962ff'] },
    },
    {
      id: 'gb-fade',
      name: 'Зелёно-синий перелив',
      category: 'smooth',
      trionesMode: 0x2f,
      elkMode: 0x94,
      sim: { type: 'fade', colors: ['#00e676', '#2962ff'] },
    },
    {
      id: 'red-pulse',
      name: 'Красная пульсация',
      category: 'pulse',
      trionesMode: 0x26,
      elkMode: 0x8b,
      sim: { type: 'pulse', colors: ['#ff2a2a'] },
    },
    {
      id: 'green-pulse',
      name: 'Зелёная пульсация',
      category: 'pulse',
      trionesMode: 0x27,
      elkMode: 0x8c,
      sim: { type: 'pulse', colors: ['#00e676'] },
    },
    {
      id: 'blue-pulse',
      name: 'Синяя пульсация',
      category: 'pulse',
      trionesMode: 0x28,
      elkMode: 0x8d,
      sim: { type: 'pulse', colors: ['#2962ff'] },
    },
    {
      id: 'yellow-pulse',
      name: 'Жёлтая пульсация',
      category: 'pulse',
      trionesMode: 0x29,
      elkMode: 0x8e,
      sim: { type: 'pulse', colors: ['#ffd600'] },
    },
    {
      id: 'cyan-pulse',
      name: 'Голубая пульсация',
      category: 'pulse',
      trionesMode: 0x2a,
      elkMode: 0x8f,
      sim: { type: 'pulse', colors: ['#00d4ff'] },
    },
    {
      id: 'purple-pulse',
      name: 'Фиолетовая пульсация',
      category: 'pulse',
      trionesMode: 0x2b,
      elkMode: 0x90,
      sim: { type: 'pulse', colors: ['#aa00ff'] },
    },
    {
      id: 'white-pulse',
      name: 'Белая пульсация',
      category: 'pulse',
      trionesMode: 0x2c,
      elkMode: 0x91,
      sim: { type: 'pulse', colors: ['#f2f6ff'] },
    },
    {
      id: 'red-strobe',
      name: 'Красный стробоскоп',
      category: 'strobe',
      trionesMode: 0x31,
      elkMode: 0x96,
      sim: { type: 'strobe', colors: ['#ff2a2a'] },
    },
    {
      id: 'blue-strobe',
      name: 'Синий стробоскоп',
      category: 'strobe',
      trionesMode: 0x33,
      elkMode: 0x98,
      sim: { type: 'strobe', colors: ['#2962ff'] },
    },
    {
      id: 'white-strobe',
      name: 'Белый стробоскоп',
      category: 'strobe',
      trionesMode: 0x37,
      elkMode: 0x9c,
      sim: { type: 'strobe', colors: ['#ffffff'] },
    },
  ];

  function clampInt(value, min, max) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function shortUuid(uuid) {
    if (typeof uuid === 'number') {
      return uuid.toString(16).padStart(4, '0').toLowerCase();
    }
    const str = String(uuid).trim().toLowerCase();
    const baseMatch = str.match(/^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/);
    if (baseMatch) return baseMatch[1];
    const hexPrefix = str.match(/^0x([0-9a-f]{4})$/);
    if (hexPrefix) return hexPrefix[1];
    return str;
  }

  function formatUuidLabel(uuid) {
    const short = shortUuid(uuid);
    if (/^[0-9a-f]{4}$/.test(short)) {
      return `0x${short.toUpperCase()}`;
    }
    return short;
  }

  function reorderRgb(r, g, b, order = 'RGB') {
    const map = {
      R: clampInt(r, 0, 255),
      G: clampInt(g, 0, 255),
      B: clampInt(b, 0, 255),
    };
    const safeOrder = CHANNEL_ORDERS.includes(order) ? order : 'RGB';
    return [map[safeOrder[0]], map[safeOrder[1]], map[safeOrder[2]]];
  }

  function scaleRgbByBrightness(r, g, b, brightnessPercent) {
    const factor = clampInt(brightnessPercent, 0, 100) / 100;
    return [
      clampInt(r * factor, 0, 255),
      clampInt(g * factor, 0, 255),
      clampInt(b * factor, 0, 255),
    ];
  }

  function mapSpeedToTrionesByte(speedPercent) {
    const pct = clampInt(speedPercent, 1, 100);
    const raw = Math.round(31 - ((pct - 1) / 99) * 30);
    return clampInt(raw, 0x01, 0x1f);
  }

  function buildPowerPacket(profile, isOn) {
    if (profile === PROFILES.ELK_BLEDOM) {
      return isOn
        ? new Uint8Array([0x7e, 0x00, 0x04, 0xf0, 0x00, 0x01, 0xff, 0x00, 0xef])
        : new Uint8Array([0x7e, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0x00, 0xef]);
    }
    return isOn
      ? new Uint8Array([0xcc, 0x23, 0x33])
      : new Uint8Array([0xcc, 0x24, 0x33]);
  }

  function buildColorPacket(profile, r, g, b, brightness = 100, channelOrder = 'RGB') {
    if (profile === PROFILES.ELK_BLEDOM) {
      const [c1, c2, c3] = reorderRgb(r, g, b, channelOrder);
      return new Uint8Array([0x7e, 0x00, 0x05, 0x03, c1, c2, c3, 0x00, 0xef]);
    }
    const [sr, sg, sb] = scaleRgbByBrightness(r, g, b, brightness);
    const [c1, c2, c3] = reorderRgb(sr, sg, sb, channelOrder);
    return new Uint8Array([0x56, c1, c2, c3, 0x00, 0xf0, 0xaa]);
  }

  function buildBrightnessPacket(profile, brightness, currentRgb, channelOrder = 'RGB') {
    const val = clampInt(brightness, 0, 100);
    if (profile === PROFILES.ELK_BLEDOM) {
      return new Uint8Array([0x7e, 0x00, 0x01, val, 0x00, 0x00, 0x00, 0x00, 0xef]);
    }
    return buildColorPacket(
      PROFILES.TRIONES,
      currentRgb.r,
      currentRgb.g,
      currentRgb.b,
      val,
      channelOrder
    );
  }

  function buildEffectPackets(profile, effectId, speedPercent = 50) {
    const effect = EFFECTS.find((e) => e.id === effectId) || EFFECTS[0];

    if (profile === PROFILES.ELK_BLEDOM) {
      const modeByte = clampInt(effect.elkMode, 0x80, 0x9c);
      const speedVal = clampInt(speedPercent, 0, 100);
      return [
        new Uint8Array([0x7e, 0x00, 0x03, modeByte, 0x03, 0x00, 0x00, 0x00, 0xef]),
        new Uint8Array([0x7e, 0x00, 0x02, speedVal, 0x00, 0x00, 0x00, 0x00, 0xef]),
      ];
    }

    const modeByte = clampInt(effect.trionesMode, 0x25, 0x38);
    const speedByte = mapSpeedToTrionesByte(speedPercent);
    return [new Uint8Array([0xbb, modeByte, speedByte, 0x44])];
  }

  function buildSpeedPacket(profile, effectId, speedPercent = 50) {
    if (profile === PROFILES.ELK_BLEDOM) {
      const speedVal = clampInt(speedPercent, 0, 100);
      return new Uint8Array([0x7e, 0x00, 0x02, speedVal, 0x00, 0x00, 0x00, 0x00, 0xef]);
    }
    const effect = EFFECTS.find((e) => e.id === effectId) || EFFECTS[0];
    const modeByte = clampInt(effect.trionesMode, 0x25, 0x38);
    const speedByte = mapSpeedToTrionesByte(speedPercent);
    return new Uint8Array([0xbb, modeByte, speedByte, 0x44]);
  }

  function bytesToHex(bytes) {
    return Array.from(bytes)
      .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'))
      .join(' ');
  }

  function parseHexString(input) {
    const cleaned = String(input || '').trim();
    if (!cleaned) {
      throw new Error('Введите хотя бы один байт в HEX (например: CC 23 33)');
    }

    let tokens = cleaned.split(/[\s,;:-]+/).filter(Boolean);

    if (tokens.length === 1 && !tokens[0].toLowerCase().startsWith('0x') && tokens[0].length > 2) {
      const raw = tokens[0];
      if (raw.length % 2 !== 0) {
        throw new Error('Нечётное количество HEX-символов в слитной строке');
      }
      tokens = raw.match(/.{1,2}/g) || [];
    }

    const bytes = [];
    for (const token of tokens) {
      const stripped = token.replace(/^0x/i, '');
      if (!/^[0-9a-fA-F]{1,2}$/.test(stripped)) {
        throw new Error(`Некорректный HEX-байт: "${token}"`);
      }
      bytes.push(parseInt(stripped, 16));
    }

    if (bytes.length === 0) {
      throw new Error('Не удалось распознать байты HEX');
    }
    if (bytes.length > 512) {
      throw new Error('Пакет слишком длинный (максимум 512 байт)');
    }

    return new Uint8Array(bytes);
  }

  function detectProtocolFromServices(servicesTree) {
    const findMatch = (targetServices, targetChars) => {
      for (const svc of servicesTree) {
        if (!targetServices.includes(svc.shortUuid)) continue;
        for (const ch of svc.characteristics) {
          if (
            targetChars.includes(ch.shortUuid) &&
            (ch.properties.writeWithoutResponse || ch.properties.write)
          ) {
            return { service: svc, characteristic: ch };
          }
        }
        for (const ch of svc.characteristics) {
          if (ch.properties.writeWithoutResponse || ch.properties.write) {
            return { service: svc, characteristic: ch };
          }
        }
      }
      return null;
    };

    const trionesMatch = findMatch(['ffd5', 'ffe5'], ['ffd9', 'ffe9']);
    if (trionesMatch) {
      return {
        profile: PROFILES.TRIONES,
        serviceUuid: trionesMatch.service.uuid,
        characteristic: trionesMatch.characteristic,
      };
    }

    const elkMatch = findMatch(['fff0'], ['fff3']);
    if (elkMatch) {
      return {
        profile: PROFILES.ELK_BLEDOM,
        serviceUuid: elkMatch.service.uuid,
        characteristic: elkMatch.characteristic,
      };
    }

    return {
      profile: PROFILES.MANUAL,
      serviceUuid: null,
      characteristic: null,
    };
  }

  function formatBytesAsMac(bytes) {
    return Array.from(bytes)
      .map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0'))
      .join(':');
  }

  function isNonTrivialMacBytes(bytes) {
    if (!bytes || bytes.length !== 6) return false;
    const allZero = bytes.every((b) => b === 0x00);
    const allFF = bytes.every((b) => b === 0xff);
    return !allZero && !allFF;
  }

  /**
   * Extract a full MAC address (AA:BB:CC:DD:EE:FF) or a trailing MAC hex suffix
   * (e.g. LEDBLE-0A1B2C -> 0A:1B:2C, ELK-BLEDOM0C1D -> 0C:1D) from a string.
   */
  function extractMacFromText(text) {
    const str = String(text || '').trim();
    if (!str) return null;

    // 1. Explicit full MAC with separators (AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF)
    const sepFull = str.match(/(?:^|[^0-9a-fA-F])([0-9a-fA-F]{2}(?:[:\-\s][0-9a-fA-F]{2}){5})(?:$|[^0-9a-fA-F])/);
    if (sepFull) {
      const hex = sepFull[1].replace(/[:\-\s]/g, '').toUpperCase();
      return { mac: hex.match(/.{2}/g).join(':'), isFull: true, hex };
    }

    // 2. Continuous 12-hex MAC (e.g. LEDBLE-BEFF1000A1B2 or BEFF1000A1B2)
    const contFull = str.match(/(?:^|[^0-9a-fA-F])([0-9a-fA-F]{12})(?:$|[^0-9a-fA-F])/);
    if (contFull) {
      const hex = contFull[1].toUpperCase();
      return { mac: hex.match(/.{2}/g).join(':'), isFull: true, hex };
    }

    // 3. Partial separated hex (e.g. 0A:1B:2C or 0A-1B-2C)
    const sepPart = str.match(/(?:^|[^0-9a-fA-F])([0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){1,4})(?:$|[^0-9a-fA-F])/);
    if (sepPart) {
      const hex = sepPart[1].replace(/[:-]/g, '').toUpperCase();
      return { mac: hex.match(/.{2}/g).join(':'), isFull: false, hex };
    }

    // 4. Trailing even-length hex suffix (4..10 hex chars) right after a non-hex char
    // Examples: LEDBLE-0A1B2C -> 0A:1B:2C, Triones-A4C138 -> A4:C1:38, ELK-BLEDOM1A2B -> 1A:2B
    const tailMatch = str.match(/(?:^|[^0-9a-fA-F])([0-9a-fA-F]{4,10})$/);
    if (tailMatch) {
      let hex = tailMatch[1].toUpperCase();
      if (hex.length % 2 === 0) {
        return { mac: hex.match(/.{2}/g).join(':'), isFull: false, hex };
      }
    }

    return null;
  }

  /**
   * Decode Bluetooth SIG System ID (0x2A23, 8 bytes) into a 6-byte hardware MAC address.
   * Supports both little-endian [M5,M4,M3,FE,FF,M2,M1,M0] and big-endian [M0,M1,M2,FF,FE,M3,M4,M5].
   */
  function extractMacFromSystemId(rawBytes, hintSuffixHex = '') {
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || []);
    if (bytes.length !== 8) return null;

    const hint = String(hintSuffixHex || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();

    const leMac = [bytes[7], bytes[6], bytes[5], bytes[2], bytes[1], bytes[0]];
    const beMac = [bytes[0], bytes[1], bytes[2], bytes[5], bytes[6], bytes[7]];

    const candidates = [];
    if (bytes[3] === 0xfe && bytes[4] === 0xff) {
      candidates.push(leMac, beMac);
    } else if (bytes[3] === 0xff && bytes[4] === 0xfe) {
      candidates.push(beMac, leMac);
    } else {
      // Non-standard EUI-64 marker, still check if middle bytes look like padding
      candidates.push(leMac, beMac);
    }

    const valid = candidates.filter(isNonTrivialMacBytes);
    if (valid.length === 0) return null;

    if (hint && hint.length >= 4) {
      for (const cand of valid) {
        const hex = cand.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
        if (hex.endsWith(hint) || hex.startsWith(hint)) {
          return { mac: formatBytesAsMac(cand), isFull: true, hex };
        }
      }
    }

    const chosen = valid[0];
    const hex = chosen.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    return { mac: formatBytesAsMac(chosen), isFull: true, hex };
  }

  /**
   * Inspect BLE advertisement manufacturerData (Map<companyId, DataView>) for an embedded 6-byte MAC.
   */
  function extractMacFromManufacturerData(manufacturerData, hintSuffixHex = '') {
    if (!manufacturerData || typeof manufacturerData.forEach !== 'function') return null;

    const hint = String(hintSuffixHex || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    let bestMatch = null;
    let fallbackSixByte = null;

    manufacturerData.forEach((dataView) => {
      if (!dataView || dataView.byteLength < 6) return;
      const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);

      // Scan every 6-byte window forward and reversed for a match with hintSuffixHex
      if (hint && hint.length >= 4) {
        for (let i = 0; i <= bytes.length - 6; i++) {
          const slice = Array.from(bytes.slice(i, i + 6));
          if (!isNonTrivialMacBytes(slice)) continue;
          const rev = slice.slice().reverse();

          for (const cand of [slice, rev]) {
            const hex = cand.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
            if (hex.endsWith(hint) || hex.startsWith(hint)) {
              bestMatch = { mac: formatBytesAsMac(cand), isFull: true, hex };
              return;
            }
          }
        }
      }

      // Common ELK-BLEDOM / Triones vendor payloads: exact 6-byte MAC or 8-byte [type, len, MAC6]
      if (!fallbackSixByte) {
        if (bytes.length === 6 && isNonTrivialMacBytes(Array.from(bytes))) {
          const slice = Array.from(bytes);
          const hex = slice.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
          fallbackSixByte = { mac: formatBytesAsMac(slice), isFull: true, hex };
        } else if (bytes.length === 8 && isNonTrivialMacBytes(Array.from(bytes.slice(2, 8)))) {
          const slice = Array.from(bytes.slice(2, 8));
          const hex = slice.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
          fallbackSixByte = { mac: formatBytesAsMac(slice), isFull: true, hex };
        }
      }
    });

    return bestMatch || fallbackSixByte;
  }

  ns.protocols = {
    QUICK_SCAN_NAME_PREFIXES,
    SERVICE_UUID_16,
    SERVICE_UUID_128,
    OPTIONAL_SERVICES,
    CHANNEL_ORDERS,
    PROFILES,
    PROFILE_META,
    EFFECTS,
    clampInt,
    shortUuid,
    formatUuidLabel,
    reorderRgb,
    scaleRgbByBrightness,
    mapSpeedToTrionesByte,
    buildPowerPacket,
    buildColorPacket,
    buildBrightnessPacket,
    buildEffectPackets,
    buildSpeedPacket,
    bytesToHex,
    parseHexString,
    detectProtocolFromServices,
    formatBytesAsMac,
    extractMacFromText,
    extractMacFromSystemId,
    extractMacFromManufacturerData,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

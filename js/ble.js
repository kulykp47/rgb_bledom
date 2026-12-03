/**
 * Web Bluetooth API Controller for RGB BLE LED Strips
 *
 * Features:
 *  - Quick scan (known LED controller prefixes) & Scan All BLE devices
 *  - Automatic GATT service/characteristic discovery & protocol detection
 *  - Fallback manual characteristic selection for unknown controllers
 *  - Serialized write queue + 70ms leading/trailing throttling with guaranteed final delivery
 *  - writeValueWithoutResponse() with automatic fallback to writeValueWithResponse()/writeValue()
 *  - gattserverdisconnected handling with quick reconnect & optional auto-reconnect
 *  - Full Demo Mode simulator with realistic GATT tree & packet logging
 */

import {
  QUICK_SCAN_NAME_PREFIXES,
  OPTIONAL_SERVICES,
  PROFILES,
  PROFILE_META,
  shortUuid,
  formatUuidLabel,
  bytesToHex,
  detectProtocolFromServices,
} from './protocols.js';

/**
 * Inspect browser & security context for Web Bluetooth compatibility.
 */
export function checkWebBluetoothSupport() {
  const isSecure = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  const hasBluetooth = typeof navigator !== 'undefined' && 'bluetooth' in navigator;

  if (!isSecure) {
    return {
      supported: false,
      secureContext: false,
      hasBluetooth,
      reason: 'insecure_context',
      title: 'Требуется защищённый контекст (HTTPS или localhost)',
      message:
        'Web Bluetooth API заблокирован браузером на незащищённых страницах. Откройте приложение через https:// или http://localhost (например, локальный сервер), либо включите «Демо-режим» для тестирования интерфейса.',
    };
  }

  if (!hasBluetooth) {
    return {
      supported: false,
      secureContext: true,
      hasBluetooth: false,
      reason: 'unsupported_browser',
      title: 'Браузер не поддерживает Web Bluetooth API',
      message:
        'Safari, Firefox и браузеры на iOS не поддерживают Web Bluetooth. Откройте страницу в Google Chrome, Microsoft Edge, Opera или Brave (на Windows, macOS, Linux или Android), либо протестируйте интерфейс в «Демо-режиме».',
    };
  }

  return {
    supported: true,
    secureContext: true,
    hasBluetooth: true,
    reason: null,
    title: '',
    message: '',
  };
}

/**
 * Create a realistic simulated GATT tree for Demo Mode.
 */
function createDemoServicesTree(profile) {
  const isElk = profile === PROFILES.ELK_BLEDOM;

  const genericAccess = {
    uuid: '00001800-0000-1000-8000-00805f9b34fb',
    shortUuid: '1800',
    characteristics: [
      {
        uuid: '00002a00-0000-1000-8000-00805f9b34fb',
        shortUuid: '2a00',
        properties: { read: true, write: false, writeWithoutResponse: false, notify: false, indicate: false },
        characteristic: null,
      },
    ],
  };

  if (isElk) {
    return [
      genericAccess,
      {
        uuid: '0000fff0-0000-1000-8000-00805f9b34fb',
        shortUuid: 'fff0',
        characteristics: [
          {
            uuid: '0000fff3-0000-1000-8000-00805f9b34fb',
            shortUuid: 'fff3',
            properties: { read: false, write: true, writeWithoutResponse: true, notify: false, indicate: false },
            characteristic: null,
          },
          {
            uuid: '0000fff4-0000-1000-8000-00805f9b34fb',
            shortUuid: 'fff4',
            properties: { read: false, write: false, writeWithoutResponse: false, notify: true, indicate: false },
            characteristic: null,
          },
        ],
      },
    ];
  }

  return [
    genericAccess,
    {
      uuid: '0000ffd5-0000-1000-8000-00805f9b34fb',
      shortUuid: 'ffd5',
      characteristics: [
        {
          uuid: '0000ffd9-0000-1000-8000-00805f9b34fb',
          shortUuid: 'ffd9',
          properties: { read: false, write: true, writeWithoutResponse: true, notify: false, indicate: false },
          characteristic: null,
        },
      ],
    },
    {
      uuid: '0000ffd0-0000-1000-8000-00805f9b34fb',
      shortUuid: 'ffd0',
      characteristics: [
        {
          uuid: '0000ffd4-0000-1000-8000-00805f9b34fb',
          shortUuid: 'ffd4',
          properties: { read: false, write: false, writeWithoutResponse: false, notify: true, indicate: false },
          characteristic: null,
        },
      ],
    },
  ];
}

export class BleLedController extends EventTarget {
  constructor(options = {}) {
    super();
    this.throttleMs = options.throttleMs ?? 70; // 60–80ms window
    this.autoReconnect = options.autoReconnect ?? true;

    this.device = null;
    this.server = null;
    this.servicesTree = [];
    this.activeServiceUuid = null;
    this.activeCharEntry = null;

    this.detectedProfile = null;
    this.protocolOverride = 'auto'; // 'auto' | 'triones' | 'elk-bledom'

    this.isDemo = false;
    this.demoProfile = PROFILES.TRIONES;
    this.isConnecting = false;
    this._intentionalDisconnect = false;
    this._reconnecting = false;

    // Serialized write queue & throttle state
    this._writeQueue = [];
    this._isFlushing = false;
    this._lastThrottleSendTs = 0;
    this._pendingThrottled = null;
    this._throttleTimer = null;

    this._onDisconnectedBound = this._handleGattDisconnected.bind(this);
  }

  get isConnected() {
    if (this.isDemo) return true;
    return Boolean(this.device && this.device.gatt && this.device.gatt.connected);
  }

  get deviceName() {
    if (this.isDemo) {
      return this.demoProfile === PROFILES.ELK_BLEDOM ? 'ELK-BLEDOM (Демо)' : 'LEDBLE-DEMO (Демо)';
    }
    return this.device?.name || this.device?.id || 'Неизвестное устройство';
  }

  get activeProfile() {
    if (this.protocolOverride !== 'auto') {
      return this.protocolOverride;
    }
    if (this.isDemo) {
      return this.demoProfile;
    }
    return this.detectedProfile || PROFILES.TRIONES;
  }

  get needsManualCharacteristic() {
    return this.isConnected && !this.isDemo && !this.activeCharEntry;
  }

  get canQuickReconnect() {
    return !this.isDemo && Boolean(this.device) && !this.isConnected;
  }

  /**
   * Emit typed CustomEvent.
   */
  _emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /**
   * Emit debug log entry.
   */
  _log(level, message, meta = {}) {
    this._emit('log', {
      timestamp: new Date(),
      level, // 'tx' | 'sys' | 'warn' | 'err' | 'demo'
      message,
      ...meta,
    });
  }

  /**
   * Enable Demo Mode (virtual LED strip simulator).
   */
  enableDemoMode(profile = this.demoProfile) {
    if (!this.isDemo && this.device?.gatt?.connected) {
      this._intentionalDisconnect = true;
      try {
        this.device.gatt.disconnect();
      } catch {
        // ignore
      }
    }

    this._clearPendingWrites();
    this.isDemo = true;
    this.demoProfile = profile === PROFILES.ELK_BLEDOM ? PROFILES.ELK_BLEDOM : PROFILES.TRIONES;
    this.servicesTree = createDemoServicesTree(this.demoProfile);

    const detected = detectProtocolFromServices(this.servicesTree);
    this.detectedProfile = detected.profile;
    this.activeServiceUuid = detected.serviceUuid;
    this.activeCharEntry = detected.characteristic;

    this._log('demo', `Демо-режим активирован (${PROFILE_META[this.activeProfile].shortLabel})`, {
      device: this.deviceName,
    });

    this._emit('statechange', this.getSnapshot());
  }

  /**
   * Switch simulated controller profile while in Demo Mode.
   */
  setDemoProfile(profile) {
    this.demoProfile = profile === PROFILES.ELK_BLEDOM ? PROFILES.ELK_BLEDOM : PROFILES.TRIONES;
    if (this.isDemo) {
      this.servicesTree = createDemoServicesTree(this.demoProfile);
      const detected = detectProtocolFromServices(this.servicesTree);
      this.detectedProfile = detected.profile;
      this.activeServiceUuid = detected.serviceUuid;
      this.activeCharEntry = detected.characteristic;
      this._log('demo', `Симулятор переключён на ${PROFILE_META[this.demoProfile].label}`);
      this._emit('statechange', this.getSnapshot());
    }
  }

  /**
   * Disable Demo Mode.
   */
  disableDemoMode() {
    if (!this.isDemo) return;
    this._clearPendingWrites();
    this.isDemo = false;
    this.servicesTree = [];
    this.activeServiceUuid = null;
    this.activeCharEntry = null;
    this.detectedProfile = null;
    this._log('sys', 'Демо-режим отключён');
    this._emit('statechange', this.getSnapshot());
  }

  /**
   * Set manual protocol override ('auto', 'triones', 'elk-bledom').
   */
  setProtocolOverride(override) {
    if (!['auto', PROFILES.TRIONES, PROFILES.ELK_BLEDOM].includes(override)) return;
    this.protocolOverride = override;
    if (this.isDemo && override !== 'auto') {
      this.setDemoProfile(override);
      return;
    }
    this._log(
      'sys',
      override === 'auto'
        ? `Протокол: автоопределение (${PROFILE_META[this.activeProfile]?.shortLabel || 'н/д'})`
        : `Выбран протокол вручную: ${PROFILE_META[override].label}`
    );
    this._emit('statechange', this.getSnapshot());
  }

  /**
   * Request a Bluetooth device and connect to its GATT server.
   * @param {{ scanAll?: boolean }} options
   */
  async connect({ scanAll = false } = {}) {
    const support = checkWebBluetoothSupport();
    if (!support.supported) {
      throw new Error(support.title);
    }

    if (this.isDemo) {
      this.disableDemoMode();
    }

    this.isConnecting = true;
    this._emit('statechange', this.getSnapshot());

    try {
      const requestOptions = scanAll
        ? {
            acceptAllDevices: true,
            optionalServices: OPTIONAL_SERVICES,
          }
        : {
            filters: QUICK_SCAN_NAME_PREFIXES.map((namePrefix) => ({ namePrefix })),
            optionalServices: OPTIONAL_SERVICES,
          };

      this._log(
        'sys',
        scanAll
          ? 'Открыт поиск всех BLE-устройств (acceptAllDevices: true)...'
          : `Быстрый поиск BLE (${QUICK_SCAN_NAME_PREFIXES.join(', ')})...`
      );

      const device = await navigator.bluetooth.requestDevice(requestOptions);

      // Clean up old device listener if switching devices
      if (this.device && this.device !== device) {
        this.device.removeEventListener('gattserverdisconnected', this._onDisconnectedBound);
        if (this.device.gatt?.connected) {
          this._intentionalDisconnect = true;
          try {
            this.device.gatt.disconnect();
          } catch {
            // ignore
          }
        }
      }

      this.device = device;
      this.device.removeEventListener('gattserverdisconnected', this._onDisconnectedBound);
      this.device.addEventListener('gattserverdisconnected', this._onDisconnectedBound);

      await this._connectGattAndDiscover();
      return this.getSnapshot();
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        this._log('sys', 'Выбор устройства отменён пользователем');
      } else {
        this._log('err', `Ошибка подключения: ${err?.message || err}`);
      }
      throw err;
    } finally {
      this.isConnecting = false;
      this._emit('statechange', this.getSnapshot());
    }
  }

  /**
   * Reconnect to the last paired BluetoothDevice without reopening the picker.
   */
  async reconnect() {
    if (!this.device) {
      throw new Error('Нет сохранённого устройства для переподключения');
    }
    if (this.isDemo) {
      this.disableDemoMode();
    }

    this.isConnecting = true;
    this._emit('statechange', this.getSnapshot());

    try {
      this._log('sys', `Переподключение к ${this.deviceName}...`);
      await this._connectGattAndDiscover();
      return this.getSnapshot();
    } catch (err) {
      this._log('err', `Не удалось переподключиться: ${err?.message || err}`);
      throw err;
    } finally {
      this.isConnecting = false;
      this._emit('statechange', this.getSnapshot());
    }
  }

  /**
   * Disconnect cleanly from the active Bluetooth device.
   */
  disconnect() {
    this._clearPendingWrites();
    if (this.isDemo) {
      this.disableDemoMode();
      return;
    }
    if (this.device?.gatt?.connected) {
      this._intentionalDisconnect = true;
      this._log('sys', `Отключение от ${this.deviceName}...`);
      this.device.gatt.disconnect();
    }
    this.server = null;
    this.servicesTree = [];
    this.activeServiceUuid = null;
    this.activeCharEntry = null;
    this.detectedProfile = null;
    this._emit('statechange', this.getSnapshot());
  }

  /**
   * Connect to GATT server, enumerate primary services & characteristics, and auto-detect protocol.
   */
  async _connectGattAndDiscover() {
    this._intentionalDisconnect = false;
    this._clearPendingWrites();

    this.server = await this.device.gatt.connect();
    this._log('sys', `GATT-соединение установлено с «${this.deviceName}»`);

    const primaryServices = await this.server.getPrimaryServices();
    const tree = [];

    for (const service of primaryServices) {
      const sEntry = {
        uuid: service.uuid,
        shortUuid: shortUuid(service.uuid),
        characteristics: [],
      };
      try {
        const chars = await service.getCharacteristics();
        for (const ch of chars) {
          sEntry.characteristics.push({
            uuid: ch.uuid,
            shortUuid: shortUuid(ch.uuid),
            properties: {
              read: Boolean(ch.properties.read),
              write: Boolean(ch.properties.write),
              writeWithoutResponse: Boolean(ch.properties.writeWithoutResponse),
              notify: Boolean(ch.properties.notify),
              indicate: Boolean(ch.properties.indicate),
            },
            characteristic: ch,
          });
        }
      } catch (err) {
        this._log(
          'warn',
          `Не удалось прочитать характеристики сервиса ${formatUuidLabel(service.uuid)}: ${err.message}`
        );
      }
      tree.push(sEntry);
    }

    this.servicesTree = tree;

    const detected = detectProtocolFromServices(tree);
    this.detectedProfile = detected.profile;
    this.activeServiceUuid = detected.serviceUuid;
    this.activeCharEntry = detected.characteristic;

    if (detected.profile === PROFILES.MANUAL || !detected.characteristic) {
      this._log(
        'warn',
        'Стандартный профиль (LEDBLE/Triones или ELK-BLEDOM) не найден. Выберите характеристику для записи вручную в консоли отладки.'
      );
      this._emit('manual-required', { servicesTree: this.servicesTree });
    } else {
      const modeStr = detected.characteristic.properties.writeWithoutResponse
        ? 'writeWithoutResponse'
        : 'writeWithResponse';
      this._log(
        'sys',
        `Определён ${PROFILE_META[detected.profile].label} (Service ${formatUuidLabel(
          detected.serviceUuid
        )}, Char ${formatUuidLabel(detected.characteristic.uuid)}, ${modeStr})`
      );
    }

    this._emit('connected', this.getSnapshot());
    this._emit('statechange', this.getSnapshot());
  }

  /**
   * Manually pick a writable characteristic from the discovered GATT tree.
   */
  selectCharacteristic(serviceUuid, charUuid) {
    const svc = this.servicesTree.find((s) => s.uuid === serviceUuid);
    if (!svc) return false;
    const ch = svc.characteristics.find((c) => c.uuid === charUuid);
    if (!ch) return false;

    if (!ch.properties.write && !ch.properties.writeWithoutResponse) {
      this._log('warn', `Характеристика ${formatUuidLabel(ch.uuid)} не поддерживает запись`);
      return false;
    }

    this.activeServiceUuid = svc.uuid;
    this.activeCharEntry = ch;

    this._log(
      'sys',
      `Выбрана характеристика записи: ${formatUuidLabel(ch.uuid)} (сервис ${formatUuidLabel(svc.uuid)})`
    );
    this._emit('statechange', this.getSnapshot());
    return true;
  }

  /**
   * Handle GATT disconnect event.
   */
  async _handleGattDisconnected() {
    const wasIntentional = this._intentionalDisconnect;
    this._intentionalDisconnect = false;
    this._clearPendingWrites();

    this.server = null;
    this.activeCharEntry = null;

    if (wasIntentional) {
      this._log('sys', `Устройство «${this.deviceName}» отключено`);
      this._emit('disconnected', { unexpected: false, deviceName: this.deviceName, canReconnect: true });
      this._emit('statechange', this.getSnapshot());
      return;
    }

    this._log('warn', `Соединение с «${this.deviceName}» потеряно (gattserverdisconnected)`);
    this._emit('disconnected', { unexpected: true, deviceName: this.deviceName, canReconnect: true });
    this._emit('statechange', this.getSnapshot());

    // Single gentle auto-reconnect attempt if enabled
    if (this.autoReconnect && this.device && !this._reconnecting && !this.isDemo) {
      this._reconnecting = true;
      this._log('sys', 'Попытка автоматического переподключения через 1.5 сек...');
      await new Promise((r) => setTimeout(r, 1500));
      try {
        if (!this.isConnected && !this.isDemo && this.device) {
          await this.reconnect();
        }
      } catch {
        this._log('warn', 'Автопереподключение не удалось — воспользуйтесь кнопкой «Переподключить»');
      } finally {
        this._reconnecting = false;
      }
    }
  }

  /**
   * Clear queued and throttled packets.
   */
  _clearPendingWrites() {
    if (this._throttleTimer) {
      clearTimeout(this._throttleTimer);
      this._throttleTimer = null;
    }
    this._pendingThrottled = null;
    this._writeQueue = [];
  }

  /**
   * Send packet immediately (queued sequentially to avoid GATT busy errors).
   * Optionally cancels any pending throttled continuous command.
   */
  sendImmediate(bytes, label = 'CMD', { cancelPending = false } = {}) {
    if (cancelPending) {
      if (this._throttleTimer) {
        clearTimeout(this._throttleTimer);
        this._throttleTimer = null;
      }
      this._pendingThrottled = null;
    }
    return this._enqueueWrite(bytes, label);
  }

  /**
   * Throttled send (leading + trailing edge, 60–80ms) for smooth continuous controls
   * (color wheel, brightness, speed). Always guarantees the final value is delivered.
   */
  sendThrottled(bytes, label = 'STREAM') {
    const now = performance.now();
    const elapsed = now - this._lastThrottleSendTs;

    if (elapsed >= this.throttleMs && !this._throttleTimer && this._writeQueue.length === 0) {
      this._lastThrottleSendTs = now;
      this._enqueueWrite(bytes, label);
      return;
    }

    // Store latest payload to send on trailing edge
    this._pendingThrottled = { bytes, label };

    if (!this._throttleTimer) {
      const delay = Math.max(10, this.throttleMs - elapsed);
      this._throttleTimer = setTimeout(() => {
        this._throttleTimer = null;
        if (this._pendingThrottled) {
          const payload = this._pendingThrottled;
          this._pendingThrottled = null;
          this._lastThrottleSendTs = performance.now();
          this._enqueueWrite(payload.bytes, payload.label);
        }
      }, delay);
    }
  }

  /**
   * Enqueue a packet onto the serialized GATT write queue.
   */
  _enqueueWrite(bytes, label) {
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

    return new Promise((resolve, reject) => {
      if (!this.isConnected) {
        resolve(false);
        return;
      }
      // Cap queue size to prevent backlog if BLE stalls
      if (this._writeQueue.length >= 12) {
        this._writeQueue.shift();
      }
      this._writeQueue.push({ bytes: payload, label, resolve, reject });
      this._flushQueue();
    });
  }

  /**
   * Drain the serialized write queue one packet at a time.
   */
  async _flushQueue() {
    if (this._isFlushing) return;
    this._isFlushing = true;

    try {
      while (this._writeQueue.length > 0) {
        const item = this._writeQueue.shift();
        if (!this.isConnected) {
          item.resolve(false);
          continue;
        }
        try {
          await this._writeBytes(item.bytes, item.label);
          item.resolve(true);
        } catch (err) {
          this._log('err', `Ошибка отправки [${item.label}]: ${err?.message || err}`, {
            hex: bytesToHex(item.bytes),
          });
          item.reject(err);
        }
      }
    } finally {
      this._isFlushing = false;
    }
  }

  /**
   * Perform the low-level GATT characteristic write (or virtual demo write).
   * Uses writeValueWithoutResponse() when supported, with automatic fallback to
   * writeValueWithResponse() / writeValue().
   */
  async _writeBytes(bytes, label) {
    const hex = bytesToHex(bytes);

    if (this.isDemo) {
      // Simulate tiny BLE radio turnaround
      await new Promise((r) => setTimeout(r, 12));
      this._log('demo', label, {
        hex,
        charUuid: this.activeCharEntry ? formatUuidLabel(this.activeCharEntry.uuid) : 'DEMO',
        profile: PROFILE_META[this.activeProfile]?.shortLabel || this.activeProfile,
      });
      return;
    }

    if (!this.activeCharEntry || !this.activeCharEntry.characteristic) {
      throw new Error('Характеристика для записи не выбрана. Выберите её в консоли отладки.');
    }

    const ch = this.activeCharEntry.characteristic;
    const props = this.activeCharEntry.properties;
    let methodUsed = 'writeValue';

    if (props.writeWithoutResponse && typeof ch.writeValueWithoutResponse === 'function') {
      try {
        await ch.writeValueWithoutResponse(bytes);
        methodUsed = 'writeNoResp';
      } catch (err) {
        // Automatic fallback if controller/OS rejects writeWithoutResponse
        if (err?.name === 'NotSupportedError' || err?.name === 'NotAllowedError') {
          if (typeof ch.writeValueWithResponse === 'function') {
            await ch.writeValueWithResponse(bytes);
            methodUsed = 'writeWithResp (fallback)';
          } else {
            await ch.writeValue(bytes);
            methodUsed = 'writeValue (fallback)';
          }
        } else {
          throw err;
        }
      }
    } else if (props.write && typeof ch.writeValueWithResponse === 'function') {
      await ch.writeValueWithResponse(bytes);
      methodUsed = 'writeWithResp';
    } else {
      await ch.writeValue(bytes);
      methodUsed = 'writeValue';
    }

    this._log('tx', label, {
      hex,
      charUuid: formatUuidLabel(ch.uuid),
      method: methodUsed,
      profile: PROFILE_META[this.activeProfile]?.shortLabel || this.activeProfile,
    });
  }

  /**
   * Snapshot of controller state for UI rendering.
   */
  getSnapshot() {
    return {
      isConnected: this.isConnected,
      isConnecting: this.isConnecting,
      isDemo: this.isDemo,
      deviceName: this.deviceName,
      detectedProfile: this.detectedProfile,
      activeProfile: this.activeProfile,
      protocolOverride: this.protocolOverride,
      profileMeta: PROFILE_META[this.activeProfile] || PROFILE_META[PROFILES.MANUAL],
      activeServiceUuid: this.activeServiceUuid,
      activeCharUuid: this.activeCharEntry?.uuid || null,
      needsManualCharacteristic: this.needsManualCharacteristic,
      canQuickReconnect: this.canQuickReconnect,
      servicesTree: this.servicesTree,
    };
  }
}

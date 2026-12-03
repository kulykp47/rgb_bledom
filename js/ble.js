/**
 * Web Bluetooth API Controller for RGB BLE LED Strips
 *
 * Works directly via file:// (<script defer>) and over HTTP/HTTPS.
 * Exposes API on globalThis.RgbBledom.ble
 *
 * Features:
 *  - Quick scan (known LED controller prefixes) & Scan All BLE devices
 *  - Favorite strip direct reconnect (session cache + getDevices + filtered picker)
 *  - Automatic GATT service/characteristic discovery & protocol detection
 *  - Fallback manual characteristic selection for unknown controllers
 *  - Serialized write queue + 70ms leading/trailing throttling with guaranteed final delivery
 *  - writeValueWithoutResponse() with automatic fallback to writeValueWithResponse()/writeValue()
 *  - gattserverdisconnected handling with quick reconnect & optional auto-reconnect
 */
((root) => {
  'use strict';

  const ns = (root.RgbBledom = root.RgbBledom || {});
  const {
    QUICK_SCAN_NAME_PREFIXES,
    OPTIONAL_SERVICES,
    PROFILES,
    PROFILE_META,
    shortUuid,
    formatUuidLabel,
    bytesToHex,
    detectProtocolFromServices,
    formatBytesAsMac,
    extractMacFromText,
    extractMacFromSystemId,
    extractMacFromManufacturerData,
  } = ns.protocols;

  /**
   * Inspect browser & security context for Web Bluetooth compatibility.
   */
  function checkWebBluetoothSupport() {
    const isSecure = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
    const hasBluetooth = typeof navigator !== 'undefined' && 'bluetooth' in navigator;

    if (!isSecure) {
      return {
        supported: false,
        secureContext: false,
        hasBluetooth,
        reason: 'insecure_context',
        title: 'Требуется защищённый контекст (HTTPS, localhost или локальный файл в Chrome/Edge)',
        message:
          'Web Bluetooth API заблокирован браузером на незащищённом HTTP. Откройте index.html локально в Google Chrome / Microsoft Edge, либо через https:// или http://localhost.',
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
          'Safari, Firefox и браузеры на iOS не поддерживают Web Bluetooth. Откройте index.html в Google Chrome, Microsoft Edge, Opera или Brave (Windows, macOS, Linux, Android).',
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

  class BleLedController extends EventTarget {
    constructor(options = {}) {
      super();
      this.throttleMs = options.throttleMs ?? 70; // 60–80ms window
      this.autoReconnect = options.autoReconnect ?? true;

      this.device = null;
      this.server = null;
      this.deviceCache = new Map(); // device.id -> BluetoothDevice

      this.servicesTree = [];
      this.activeServiceUuid = null;
      this.activeCharEntry = null;

      this.detectedProfile = null;
      this.detectedMac = '';
      this.detectedMacFull = false;
      this.detectedMacSource = '';
      this._advAbortController = null;
      this.protocolOverride = 'auto'; // 'auto' | 'triones' | 'elk-bledom'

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
      return Boolean(this.device && this.device.gatt && this.device.gatt.connected);
    }

    get deviceId() {
      return this.device?.id || null;
    }

    get bleName() {
      return this.device?.name || '';
    }

    get deviceName() {
      return this.device?.name || this.device?.id || 'Неизвестное устройство';
    }

    get activeProfile() {
      if (this.protocolOverride !== 'auto') {
        return this.protocolOverride;
      }
      return this.detectedProfile || PROFILES.TRIONES;
    }

    get needsManualCharacteristic() {
      return this.isConnected && !this.activeCharEntry;
    }

    get canQuickReconnect() {
      return Boolean(this.device) && !this.isConnected;
    }

    _emit(type, detail = {}) {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    _log(level, message, meta = {}) {
      this._emit('log', {
        timestamp: new Date(),
        level,
        message,
        ...meta,
      });
    }

    setProtocolOverride(override) {
      if (!['auto', PROFILES.TRIONES, PROFILES.ELK_BLEDOM].includes(override)) return;
      this.protocolOverride = override;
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
        await this._attachAndConnect(device);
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

    hasCachedDevice(deviceId) {
      return Boolean(deviceId && this.deviceCache.has(deviceId));
    }

    /**
     * Connect to a saved favorite strip.
     * 1. Uses session deviceCache if this strip was connected earlier in the session.
     * 2. Uses navigator.bluetooth.getDevices() if browser persistent permissions are enabled.
     * 3. Falls back to requestDevice() pre-filtered by bleName (or all devices to bind a manual MAC entry).
     */
    async connectToFavorite(favorite, { forcePicker = false } = {}) {
      const support = checkWebBluetoothSupport();
      if (!support.supported) {
        throw new Error(support.title);
      }

      this.isConnecting = true;
      this._emit('statechange', this.getSnapshot());

      try {
        let targetDevice = null;

        if (!forcePicker) {
          // 1. Check in-memory session cache strictly by deviceId if bound
          if (favorite.deviceId) {
            if (this.deviceCache.has(favorite.deviceId)) {
              targetDevice = this.deviceCache.get(favorite.deviceId);
            }
          } else if (favorite.bleName) {
            const matchingCached = Array.from(this.deviceCache.values()).filter(
              (dev) => dev.name && dev.name === favorite.bleName
            );
            if (matchingCached.length === 1) {
              targetDevice = matchingCached[0];
            }
          }

          // 2. Check browser persistent permitted devices (if supported)
          if (!targetDevice && typeof navigator.bluetooth.getDevices === 'function') {
            try {
              const permitted = await navigator.bluetooth.getDevices();
              if (favorite.deviceId) {
                targetDevice = permitted.find((d) => d.id === favorite.deviceId) || null;
              } else if (favorite.bleName) {
                const byName = permitted.filter((d) => d.name === favorite.bleName);
                if (byName.length === 1) targetDevice = byName[0];
              }
              if (targetDevice) {
                this.deviceCache.set(targetDevice.id, targetDevice);
              }
            } catch {
              // Persistent getDevices may be unavailable in some contexts
            }
          }
        }

        // Try direct GATT connect if we found a cached/permitted device
        if (targetDevice) {
          this._log('sys', `Быстрое подключение к избранной ленте «${favorite.name}»...`);
          try {
            await this._attachAndConnect(targetDevice);
            return this.getSnapshot();
          } catch (directErr) {
            this._log(
              'warn',
              `Прямое подключение не удалось (${directErr?.message || directErr}), открываем выбор устройства...`
            );
          }
        }

        // 3. Fallback: open browser BLE picker (filtered by exact bleName if known)
        const hasBleName = Boolean(favorite.bleName && favorite.bleName.trim());
        const requestOptions =
          hasBleName && !forcePicker
            ? {
                filters: [{ name: favorite.bleName.trim() }],
                optionalServices: OPTIONAL_SERVICES,
              }
            : {
                acceptAllDevices: true,
                optionalServices: OPTIONAL_SERVICES,
              };

        this._log(
          'sys',
          hasBleName && !forcePicker
            ? `Поиск избранной ленты «${favorite.name}» (${favorite.bleName})...`
            : `Выберите BLE-устройство для привязки к «${favorite.name}»${favorite.mac ? ` (${favorite.mac})` : ''}...`
        );

        const picked = await navigator.bluetooth.requestDevice(requestOptions);
        await this._attachAndConnect(picked);
        return this.getSnapshot();
      } catch (err) {
        if (err?.name === 'NotFoundError') {
          this._log('sys', 'Выбор устройства отменён пользователем');
        } else {
          this._log('err', `Ошибка подключения к «${favorite.name}»: ${err?.message || err}`);
        }
        throw err;
      } finally {
        this.isConnecting = false;
        this._emit('statechange', this.getSnapshot());
      }
    }

    async _attachAndConnect(device) {
      if (device?.id) {
        this.deviceCache.set(device.id, device);
      }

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
    }

    async reconnect() {
      if (!this.device) {
        throw new Error('Нет сохранённого устройства для переподключения');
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

    _stopAdvertisementSniff() {
      if (this._advAbortController) {
        try {
          this._advAbortController.abort();
        } catch {
          // ignore
        }
        this._advAbortController = null;
      }
    }

    disconnect() {
      this._clearPendingWrites();
      this._stopAdvertisementSniff();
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
      this.detectedMac = '';
      this.detectedMacFull = false;
      this.detectedMacSource = '';
      this._emit('statechange', this.getSnapshot());
    }

    async _connectGattAndDiscover() {
      this._intentionalDisconnect = false;
      this._clearPendingWrites();
      this._stopAdvertisementSniff();
      this.detectedMac = '';
      this.detectedMacFull = false;
      this.detectedMacSource = '';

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

      // Automatically detect MAC address from BLE name, GATT 0x180A/0x1800, or readable chars
      await this._detectDeviceMac(tree);

      this._emit('connected', this.getSnapshot());
      this._emit('statechange', this.getSnapshot());
    }

    /**
     * Multi-source MAC detection:
     *  1. Full or partial MAC embedded in device.name (e.g. LEDBLE-0A1B2C, AA:BB:CC:DD:EE:FF)
     *  2. GATT Device Information (0x180A) -> System ID (0x2A23, EUI-64) & Serial Number (0x2A25)
     *  3. GATT Generic Access (0x1800) -> Device Name (0x2A00) & other small readable characteristics
     *  4. Background watchAdvertisements() manufacturerData scan if still not a full 6-byte MAC
     */
    async _detectDeviceMac(tree) {
      let best = null; // { mac, isFull, hex, source }
      let hintSuffixHex = '';

      const consider = (candidate, source) => {
        if (!candidate || !candidate.mac) return;
        if (!hintSuffixHex && candidate.hex) {
          hintSuffixHex = candidate.hex;
        }
        if (
          !best ||
          (candidate.isFull && !best.isFull) ||
          (!best.isFull && candidate.hex.length > best.hex.length)
        ) {
          best = { ...candidate, source };
        }
      };

      // 1. Check advertised BLE name first
      const fromName = extractMacFromText(this.device?.name || '');
      consider(fromName, 'имя BLE');

      // 2. Inspect readable GATT characteristics (System ID 0x2A23, Serial 0x2A25, Device Name 0x2A00, etc.)
      if (!best?.isFull) {
        const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
        const readableChars = [];

        for (const svc of tree) {
          for (const ch of svc.characteristics) {
            if (!ch.properties.read || !ch.characteristic) continue;
            // Prioritize standard Device Info / Generic Access characteristics first
            let priority = 5;
            if (ch.shortUuid === '2a23') priority = 1; // System ID (EUI-64 -> MAC)
            else if (ch.shortUuid === '2a25') priority = 2; // Serial Number
            else if (ch.shortUuid === '2a00') priority = 3; // GAP Device Name
            else if (svc.shortUuid === '180a') priority = 4; // Other Device Information fields
            readableChars.push({ svc, ch, priority });
          }
        }

        readableChars.sort((a, b) => a.priority - b.priority);

        for (const { ch } of readableChars) {
          if (best?.isFull) break;
          if (!this.isConnected) break;
          try {
            const view = await ch.characteristic.readValue();
            if (!view || view.byteLength === 0) continue;
            const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

            if (ch.shortUuid === '2a23') {
              const fromSysId = extractMacFromSystemId(bytes, hintSuffixHex);
              consider(fromSysId, 'GATT System ID (0x2A23)');
              continue;
            }

            if (ch.shortUuid === '2a25' && bytes.length === 6) {
              const allPrintable = Array.from(bytes).every((b) => b >= 0x20 && b <= 0x7e);
              if (!allPrintable) {
                const mac = formatBytesAsMac(bytes);
                const hex = mac.replace(/:/g, '');
                consider({ mac, isFull: true, hex }, 'GATT Serial Number (0x2A25)');
                continue;
              }
            }

            if (decoder && bytes.length <= 64) {
              const text = decoder.decode(bytes).replace(/\0/g, '').trim();
              if (text) {
                const parsed = extractMacFromText(text);
                if (parsed) {
                  consider(parsed, `GATT ${formatUuidLabel(ch.uuid)}`);
                }
              }
            }
          } catch {
            // Some controllers reject reads on certain characteristics; ignore safely
          }
        }
      }

      if (best) {
        this.detectedMac = best.mac;
        this.detectedMacFull = best.isFull;
        this.detectedMacSource = best.source;
        this._log(
          'sys',
          best.isFull
            ? `MAC-адрес определён автоматически: ${best.mac} (${best.source})`
            : `Определён фрагмент MAC: ${best.mac} (${best.source})`
        );
      }

      // 3. Opportunistically listen to BLE advertisements briefly if we don't have a full 6-byte MAC yet
      if (!this.detectedMacFull) {
        this._sniffMacFromAdvertisements(this.device, hintSuffixHex);
      }
    }

    _sniffMacFromAdvertisements(device, hintSuffixHex) {
      if (!device || typeof device.watchAdvertisements !== 'function') return;
      if (typeof AbortController === 'undefined') return;

      this._stopAdvertisementSniff();
      const ac = new AbortController();
      this._advAbortController = ac;

      const onAdv = (event) => {
        let found = extractMacFromManufacturerData(event.manufacturerData, hintSuffixHex);
        let source = 'BLE Advertisement (Manufacturer Data)';

        if (!found && event.name) {
          const fromAdvName = extractMacFromText(event.name);
          if (fromAdvName && (fromAdvName.isFull || fromAdvName.hex.length > this.detectedMac.replace(/:/g, '').length)) {
            found = fromAdvName;
            source = 'BLE Advertisement (Name)';
          }
        }

        if (found && (!this.detectedMacFull || found.isFull)) {
          this.detectedMac = found.mac;
          this.detectedMacFull = found.isFull;
          this.detectedMacSource = source;
          this._log('sys', `MAC-адрес получен из эфира: ${found.mac} (${source})`);
          this._emit('mac-detected', this.getSnapshot());
          this._emit('statechange', this.getSnapshot());
          if (found.isFull) {
            this._stopAdvertisementSniff();
          }
        }
      };

      device.addEventListener('advertisementreceived', onAdv, { signal: ac.signal });

      device.watchAdvertisements({ signal: ac.signal }).catch(() => {
        // Optional browser feature; ignore if unsupported or requires flag
      });

      // Automatically stop sniffing after 2.5 seconds
      setTimeout(() => {
        if (this._advAbortController === ac) {
          this._stopAdvertisementSniff();
        }
      }, 2500);
    }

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

      if (this.autoReconnect && this.device && !this._reconnecting) {
        this._reconnecting = true;
        this._log('sys', 'Попытка автоматического переподключения через 1.5 сек...');
        await new Promise((r) => setTimeout(r, 1500));
        try {
          if (!this.isConnected && this.device) {
            await this.reconnect();
          }
        } catch {
          this._log('warn', 'Автопереподключение не удалось — воспользуйтесь кнопкой «Переподключить»');
        } finally {
          this._reconnecting = false;
        }
      }
    }

    _clearPendingWrites() {
      if (this._throttleTimer) {
        clearTimeout(this._throttleTimer);
        this._throttleTimer = null;
      }
      this._pendingThrottled = null;
      this._writeQueue = [];
    }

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

    sendThrottled(bytes, label = 'STREAM') {
      const now = performance.now();
      const elapsed = now - this._lastThrottleSendTs;

      if (elapsed >= this.throttleMs && !this._throttleTimer && this._writeQueue.length === 0) {
        this._lastThrottleSendTs = now;
        this._enqueueWrite(bytes, label);
        return;
      }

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

    _enqueueWrite(bytes, label) {
      const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

      return new Promise((resolve, reject) => {
        if (!this.isConnected) {
          resolve(false);
          return;
        }
        if (this._writeQueue.length >= 12) {
          this._writeQueue.shift();
        }
        this._writeQueue.push({ bytes: payload, label, resolve, reject });
        this._flushQueue();
      });
    }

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

    async _writeBytes(bytes, label) {
      const hex = bytesToHex(bytes);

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

    getSnapshot() {
      return {
        isConnected: this.isConnected,
        isConnecting: this.isConnecting,
        deviceId: this.deviceId,
        bleName: this.bleName,
        deviceName: this.deviceName,
        detectedMac: this.detectedMac,
        detectedMacFull: this.detectedMacFull,
        detectedMacSource: this.detectedMacSource,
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

  ns.ble = {
    checkWebBluetoothSupport,
    BleLedController,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

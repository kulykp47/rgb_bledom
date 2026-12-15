/**
 * Web Bluetooth API Controller for RGB BLE LED Strips
 *
 * Works in the Electron portable Windows app, via file:// (<script defer>), and over HTTP/HTTPS.
 * Exposes API on globalThis.RgbBledom.ble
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
    detectProtocolFromServices,
  } = ns.protocols;

  const tr = (key, fallback) => (ns.i18n && typeof ns.i18n.t === 'function' ? ns.i18n.t(key) : fallback);

  /**
   * Inspect runtime & security context for Web Bluetooth compatibility.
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
        title: tr(
          'compat.insecureTitle',
          'Secure context required (HTTPS, localhost, or local file in Chrome/Edge)'
        ),
        message: tr(
          'compat.insecureMessage',
          'Web Bluetooth API is blocked on insecure HTTP. Use the portable Windows app or open index.html locally in Google Chrome / Microsoft Edge.'
        ),
      };
    }

    if (!hasBluetooth) {
      return {
        supported: false,
        secureContext: true,
        hasBluetooth: false,
        reason: 'unsupported_browser',
        title: tr('compat.unsupportedTitle', 'Web Bluetooth API is not supported'),
        message: tr(
          'compat.unsupportedMessage',
          'Safari, Firefox, and iOS browsers do not support Web Bluetooth. Use the portable Windows app or Google Chrome, Microsoft Edge, Opera, or Brave.'
        ),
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
      this.activeServiceUuid = null;
      this.activeCharEntry = null;
      this.detectedProfile = null;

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

    get deviceName() {
      return this.device?.name || this.device?.id || tr('ble.unknownDevice', 'Unknown device');
    }

    get activeProfile() {
      return this.detectedProfile && this.detectedProfile !== PROFILES.UNKNOWN
        ? this.detectedProfile
        : PROFILES.TRIONES;
    }

    get isUnsupportedDevice() {
      return this.isConnected && !this.activeCharEntry;
    }

    get canQuickReconnect() {
      return Boolean(this.device) && !this.isConnected;
    }

    _emit(type, detail = {}) {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    buildRequestOptions({ scanAll = false } = {}) {
      return scanAll
        ? {
            acceptAllDevices: true,
            optionalServices: OPTIONAL_SERVICES,
          }
        : {
            filters: QUICK_SCAN_NAME_PREFIXES.map((namePrefix) => ({ namePrefix })),
            optionalServices: OPTIONAL_SERVICES,
          };
    }

    async connect({ scanAll = false } = {}) {
      const support = checkWebBluetoothSupport();
      if (!support.supported) {
        throw new Error(support.title);
      }

      this.isConnecting = true;
      this._emit('statechange', this.getSnapshot());

      try {
        const device = await navigator.bluetooth.requestDevice(this.buildRequestOptions({ scanAll }));
        return await this._attachAndConnect(device);
      } finally {
        this.isConnecting = false;
        this._emit('statechange', this.getSnapshot());
      }
    }

    async connectToDevice(device) {
      if (!device) {
        throw new Error(tr('ble.errNoDevice', 'No Bluetooth device selected'));
      }

      this.isConnecting = true;
      this._emit('statechange', this.getSnapshot());

      try {
        return await this._attachAndConnect(device);
      } finally {
        this.isConnecting = false;
        this._emit('statechange', this.getSnapshot());
      }
    }

    async _attachAndConnect(device) {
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
    }

    async reconnect() {
      if (!this.device) {
        throw new Error(tr('ble.errNoReconnect', 'No previous device to reconnect'));
      }

      this.isConnecting = true;
      this._emit('statechange', this.getSnapshot());

      try {
        await this._connectGattAndDiscover();
        return this.getSnapshot();
      } finally {
        this.isConnecting = false;
        this._emit('statechange', this.getSnapshot());
      }
    }

    disconnect() {
      this._clearPendingWrites();
      if (this.device?.gatt?.connected) {
        this._intentionalDisconnect = true;
        this.device.gatt.disconnect();
      }
      this.server = null;
      this.activeServiceUuid = null;
      this.activeCharEntry = null;
      this.detectedProfile = null;
      this._emit('statechange', this.getSnapshot());
    }

    async _connectGattAndDiscover() {
      this._intentionalDisconnect = false;
      this._clearPendingWrites();

      this.server = await this.device.gatt.connect();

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
        } catch {
          // Ignore services whose characteristics cannot be enumerated
        }
        tree.push(sEntry);
      }

      const detected = detectProtocolFromServices(tree);
      this.detectedProfile = detected.profile;
      this.activeServiceUuid = detected.serviceUuid;
      this.activeCharEntry = detected.characteristic;

      this._emit('connected', this.getSnapshot());
      this._emit('statechange', this.getSnapshot());
    }

    async _handleGattDisconnected() {
      const wasIntentional = this._intentionalDisconnect;
      this._intentionalDisconnect = false;
      this._clearPendingWrites();

      this.server = null;
      this.activeCharEntry = null;

      if (wasIntentional) {
        this._emit('disconnected', { unexpected: false, deviceName: this.deviceName, canReconnect: true });
        this._emit('statechange', this.getSnapshot());
        return;
      }

      this._emit('disconnected', { unexpected: true, deviceName: this.deviceName, canReconnect: true });
      this._emit('statechange', this.getSnapshot());

      if (this.autoReconnect && this.device && !this._reconnecting) {
        this._reconnecting = true;
        await new Promise((r) => setTimeout(r, 1500));
        try {
          if (!this.isConnected && this.device) {
            await this.reconnect();
          }
        } catch {
          // User can retry via the Quick Reconnect banner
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
            await this._writeBytes(item.bytes);
            item.resolve(true);
          } catch (err) {
            item.reject(err);
          }
        }
      } finally {
        this._isFlushing = false;
      }
    }

    async _writeBytes(bytes) {
      if (!this.activeCharEntry || !this.activeCharEntry.characteristic) {
        throw new Error(
          tr(
            'ble.errNoWriteChar',
            'Device does not support control (no writable characteristic found).'
          )
        );
      }

      const ch = this.activeCharEntry.characteristic;
      const props = this.activeCharEntry.properties;

      if (props.writeWithoutResponse && typeof ch.writeValueWithoutResponse === 'function') {
        try {
          await ch.writeValueWithoutResponse(bytes);
        } catch (err) {
          if (err?.name === 'NotSupportedError' || err?.name === 'NotAllowedError') {
            if (typeof ch.writeValueWithResponse === 'function') {
              await ch.writeValueWithResponse(bytes);
            } else {
              await ch.writeValue(bytes);
            }
          } else {
            throw err;
          }
        }
      } else if (props.write && typeof ch.writeValueWithResponse === 'function') {
        await ch.writeValueWithResponse(bytes);
      } else {
        await ch.writeValue(bytes);
      }
    }

    getSnapshot() {
      return {
        isConnected: this.isConnected,
        isConnecting: this.isConnecting,
        deviceName: this.deviceName,
        detectedProfile: this.detectedProfile,
        activeProfile: this.activeProfile,
        profileMeta: PROFILE_META[this.detectedProfile || this.activeProfile] || PROFILE_META[PROFILES.UNKNOWN],
        activeServiceUuid: this.activeServiceUuid,
        activeCharUuid: this.activeCharEntry?.uuid || null,
        isUnsupportedDevice: this.isUnsupportedDevice,
        canQuickReconnect: this.canQuickReconnect,
      };
    }
  }

  ns.ble = {
    checkWebBluetoothSupport,
    BleLedController,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);

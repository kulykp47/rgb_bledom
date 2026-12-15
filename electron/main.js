'use strict';

const { app, BrowserWindow, Menu, ipcMain, nativeImage, nativeTheme, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// Enable Web Bluetooth API in Chromium across Windows 10/11 & Linux
app.commandLine.appendSwitch('enable-web-bluetooth');
app.commandLine.appendSwitch('enable-experimental-web-platform-features');

const SETTINGS_FILENAME = 'rgb-bledom-settings.json';
const DEFAULT_BOUNDS = { width: 1080, height: 800 };
const THEME_MODES = new Set(['system', 'light', 'dark']);
const THEME_PALETTES = {
  dark: {
    backgroundColor: '#08090d',
    titleBarColor: '#08090d',
    titleBarSymbolColor: '#cbd5e1',
  },
  light: {
    backgroundColor: '#f1f5f9',
    titleBarColor: '#f1f5f9',
    titleBarSymbolColor: '#334155',
  },
};

let mainWindow = null;
let selectBluetoothCallback = null;
let bluetoothPairingCallback = null;
let scanActive = false;
let isScanCancelled = false;
let lastDiscoveredDevices = [];
let configCleared = false;

/* -------------------------------------------------------------------------- */
/* Internal App Settings Persistence (stored inside app userData only)        */
/* -------------------------------------------------------------------------- */

function getSettingsFilePath() {
  return path.join(app.getPath('userData'), SETTINGS_FILENAME);
}

function readSettingsFile() {
  const filePath = getSettingsFilePath();
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeSettingsFile(mergedData) {
  const filePath = getSettingsFilePath();
  const dir = path.dirname(filePath);
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(mergedData, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    return false;
  }
}

function deleteSettingsFile() {
  const filePath = getSettingsFilePath();
  const tmpPath = `${filePath}.tmp`;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    return true;
  } catch {
    return false;
  }
}

function sanitizeThemeMode(value) {
  return THEME_MODES.has(value) ? value : 'system';
}

function getResolvedTheme() {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function syncWindowChromeTheme() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const resolved = getResolvedTheme();
  const palette = THEME_PALETTES[resolved];
  try {
    mainWindow.setBackgroundColor(palette.backgroundColor);
  } catch {
    // ignore on platforms that reject runtime background color changes
  }
  if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
    try {
      mainWindow.setTitleBarOverlay({
        color: palette.titleBarColor,
        symbolColor: palette.titleBarSymbolColor,
        height: 36,
      });
    } catch {
      // ignore
    }
  }
}

function applyNativeTheme(mode) {
  const safeMode = sanitizeThemeMode(mode);
  nativeTheme.themeSource = safeMode;
  syncWindowChromeTheme();
  return getResolvedTheme();
}

function resolveInitialWindowBounds(savedWindow) {
  const width =
    Number.isFinite(savedWindow?.width) && savedWindow.width >= 760
      ? Math.round(savedWindow.width)
      : DEFAULT_BOUNDS.width;
  const height =
    Number.isFinite(savedWindow?.height) && savedWindow.height >= 600
      ? Math.round(savedWindow.height)
      : DEFAULT_BOUNDS.height;

  const result = { width, height, maximized: Boolean(savedWindow?.maximized) };

  if (Number.isFinite(savedWindow?.x) && Number.isFinite(savedWindow?.y)) {
    const x = Math.round(savedWindow.x);
    const y = Math.round(savedWindow.y);
    const displays = screen.getAllDisplays();
    const visible = displays.some(({ workArea }) => {
      return (
        x + width > workArea.x + 80 &&
        x < workArea.x + workArea.width - 80 &&
        y + height > workArea.y + 60 &&
        y < workArea.y + workArea.height - 60
      );
    });
    if (visible) {
      result.x = x;
      result.y = y;
    }
  }

  return result;
}

/* -------------------------------------------------------------------------- */
/* Bluetooth Discovery Cleanup Helpers                                        */
/* -------------------------------------------------------------------------- */

function clearBluetoothCallbacks() {
  if (typeof selectBluetoothCallback === 'function') {
    const cb = selectBluetoothCallback;
    selectBluetoothCallback = null;
    try {
      cb('');
    } catch {
      // ignore
    }
  }
  if (typeof bluetoothPairingCallback === 'function') {
    const cb = bluetoothPairingCallback;
    bluetoothPairingCallback = null;
    try {
      cb({ confirmed: false });
    } catch {
      // ignore
    }
  }
  scanActive = false;
  isScanCancelled = false;
  lastDiscoveredDevices = [];
}

/* -------------------------------------------------------------------------- */
/* Window Lifecycle                                                           */
/* -------------------------------------------------------------------------- */

function createMainWindow() {
  Menu.setApplicationMenu(null);

  const saved = readSettingsFile();
  const initialThemeMode = sanitizeThemeMode(saved.theme);
  nativeTheme.themeSource = initialThemeMode;
  const resolvedTheme = getResolvedTheme();
  const palette = THEME_PALETTES[resolvedTheme];

  const initialBounds = resolveInitialWindowBounds(saved._window);
  const isWin = process.platform === 'win32';
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const appIcon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined;

  const winOptions = {
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: 760,
    minHeight: 600,
    title: 'RGB BLEDOM',
    backgroundColor: palette.backgroundColor,
    show: false,
    autoHideMenuBar: true,
    icon: appIcon && !appIcon.isEmpty() ? appIcon : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
      backgroundThrottling: false,
    },
  };

  if (typeof initialBounds.x === 'number' && typeof initialBounds.y === 'number') {
    winOptions.x = initialBounds.x;
    winOptions.y = initialBounds.y;
  }

  if (isWin) {
    winOptions.titleBarStyle = 'hidden';
    winOptions.titleBarOverlay = {
      color: palette.titleBarColor,
      symbolColor: palette.titleBarSymbolColor,
      height: 36,
    };
  }

  mainWindow = new BrowserWindow(winOptions);

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    if (initialBounds.maximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
  });

  // Prevent DevTools hotkeys in packaged builds
  if (app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      const key = String(input.key || '').toLowerCase();
      if (
        key === 'f12' ||
        ((input.control || input.meta) && input.shift && (key === 'i' || key === 'j' || key === 'c'))
      ) {
        event.preventDefault();
      }
    });
  }

  // Block unexpected navigations & popups
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  // Handle Web Bluetooth device discovery for the in-app BLE picker modal
  mainWindow.webContents.on('select-bluetooth-device', (event, deviceList, callback) => {
    event.preventDefault();

    if (isScanCancelled || !scanActive) {
      selectBluetoothCallback = null;
      isScanCancelled = false;
      try {
        callback('');
      } catch {
        // ignore
      }
      return;
    }

    selectBluetoothCallback = callback;

    const seen = new Set();
    const sanitized = [];
    for (const dev of Array.isArray(deviceList) ? deviceList : []) {
      if (!dev?.deviceId || seen.has(dev.deviceId)) continue;
      seen.add(dev.deviceId);
      sanitized.push({
        deviceId: String(dev.deviceId),
        deviceName: typeof dev.deviceName === 'string' ? dev.deviceName : '',
      });
    }

    lastDiscoveredDevices = sanitized;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bluetooth:devices', sanitized);
    }
  });

  // Handle Windows / Linux BLE pairing confirmation or PIN prompts
  mainWindow.webContents.session.setBluetoothPairingHandler((details, callback) => {
    bluetoothPairingCallback = callback;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bluetooth:pairing-request', {
        deviceId: String(details?.deviceId || ''),
        pairingKind: String(details?.pairingKind || 'confirm'),
        pin: details?.pin ? String(details.pin) : '',
      });
    } else {
      bluetoothPairingCallback = null;
      callback({ confirmed: false });
    }
  });

  // Persist window geometry into internal app userData storage on close
  mainWindow.on('close', () => {
    if (!mainWindow || mainWindow.isDestroyed() || configCleared) return;
    const isMax = mainWindow.isMaximized();
    const bounds = isMax ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    const current = readSettingsFile();
    writeSettingsFile({
      ...current,
      _window: {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        maximized: isMax,
      },
    });
  });

  mainWindow.on('closed', () => {
    clearBluetoothCallbacks();
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));
}

/* -------------------------------------------------------------------------- */
/* IPC Handlers                                                               */
/* -------------------------------------------------------------------------- */

ipcMain.on('settings:load', (event) => {
  const data = readSettingsFile();
  const { _window, ...userSettings } = data;
  event.returnValue = Object.keys(userSettings).length > 0 ? userSettings : null;
});

ipcMain.handle('settings:save', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return false;
  configCleared = false;
  const { _window: _ignored, ...safePayload } = payload;
  if (typeof safePayload.theme === 'string') {
    applyNativeTheme(safePayload.theme);
  }
  const current = readSettingsFile();
  const next = { ...safePayload };
  if (current._window && typeof current._window === 'object') {
    next._window = current._window;
  }
  return writeSettingsFile(next);
});

ipcMain.handle('settings:clear', () => {
  configCleared = true;
  const deleted = deleteSettingsFile();
  const resolvedTheme = applyNativeTheme('system');
  return { ok: deleted, resolvedTheme };
});

ipcMain.on('theme:get-resolved', (event) => {
  event.returnValue = getResolvedTheme();
});

ipcMain.handle('theme:set', (_event, mode) => {
  const safeMode = sanitizeThemeMode(mode);
  const resolved = applyNativeTheme(safeMode);
  return { mode: safeMode, resolved };
});

ipcMain.on('app:get-system-languages', (event) => {
  const langs = [];
  try {
    if (typeof app.getPreferredSystemLanguages === 'function') {
      const pref = app.getPreferredSystemLanguages();
      if (Array.isArray(pref)) langs.push(...pref);
    }
  } catch {
    // ignore
  }
  try {
    const locale = app.getLocale();
    if (locale) langs.push(locale);
  } catch {
    // ignore
  }
  event.returnValue = langs;
});

ipcMain.on('app:get-version', (event) => {
  event.returnValue = app.getVersion();
});

ipcMain.on('bluetooth:begin-scan', () => {
  if (typeof selectBluetoothCallback === 'function') {
    const prev = selectBluetoothCallback;
    selectBluetoothCallback = null;
    try {
      prev('');
    } catch {
      // ignore
    }
  }
  scanActive = true;
  isScanCancelled = false;
  lastDiscoveredDevices = [];
});

ipcMain.on('bluetooth:resume-scan', () => {
  scanActive = true;
  isScanCancelled = false;
  if (mainWindow && !mainWindow.isDestroyed() && lastDiscoveredDevices.length > 0) {
    mainWindow.webContents.send('bluetooth:devices', lastDiscoveredDevices);
  }
});

ipcMain.on('bluetooth:select-device', (_event, deviceId) => {
  const cb = selectBluetoothCallback;
  selectBluetoothCallback = null;
  scanActive = false;
  isScanCancelled = false;
  if (typeof cb === 'function') {
    try {
      cb(String(deviceId || ''));
    } catch {
      // ignore
    }
  }
});

ipcMain.on('bluetooth:cancel-scan', () => {
  const cb = selectBluetoothCallback;
  selectBluetoothCallback = null;
  scanActive = false;
  if (typeof cb === 'function') {
    isScanCancelled = false;
    try {
      cb('');
    } catch {
      // ignore
    }
  } else {
    isScanCancelled = true;
  }
});

ipcMain.on('bluetooth:pairing-response', (_event, response) => {
  const cb = bluetoothPairingCallback;
  bluetoothPairingCallback = null;
  if (typeof cb === 'function') {
    try {
      cb(response && typeof response === 'object' ? response : { confirmed: false });
    } catch {
      // ignore
    }
  }
});

/* -------------------------------------------------------------------------- */
/* Application Bootstrap                                                      */
/* -------------------------------------------------------------------------- */

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    nativeTheme.on('updated', () => {
      syncWindowChromeTheme();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('theme:system-updated', getResolvedTheme());
      }
    });

    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    clearBluetoothCallbacks();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

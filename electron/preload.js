'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  platform: process.platform,
  hasCustomTitlebar: process.platform === 'win32',

  loadSettings: () => ipcRenderer.sendSync('settings:load'),
  saveSettings: (payload) => ipcRenderer.invoke('settings:save', payload),

  beginBluetoothScan: () => ipcRenderer.send('bluetooth:begin-scan'),
  resumeBluetoothScan: () => ipcRenderer.send('bluetooth:resume-scan'),
  selectBluetoothDevice: (deviceId) => ipcRenderer.send('bluetooth:select-device', String(deviceId || '')),
  cancelBluetoothScan: () => ipcRenderer.send('bluetooth:cancel-scan'),

  onBluetoothDevices: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, devices) => callback(devices);
    ipcRenderer.on('bluetooth:devices', listener);
    return () => ipcRenderer.removeListener('bluetooth:devices', listener);
  },

  onBluetoothPairingRequest: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, details) => callback(details);
    ipcRenderer.on('bluetooth:pairing-request', listener);
    return () => ipcRenderer.removeListener('bluetooth:pairing-request', listener);
  },

  sendBluetoothPairingResponse: (response) => {
    ipcRenderer.send('bluetooth:pairing-response', response);
  },
});

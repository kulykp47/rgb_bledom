pub mod manager;
pub mod queue;

use crate::protocols::ProtocolProfile;

/// Current Bluetooth adapter hardware/radio status on the host machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdapterStatus {
    Ready,
    PoweredOff,
    Unavailable,
}

/// Discovered BLE peripheral entry displayed in the BLE Picker modal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredDevice {
    pub id: String,
    pub name: String,
    pub address: String,
    pub is_led: bool,
    pub rssi: Option<i16>,
}

/// Snapshot of the active BLE controller connection state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleSnapshot {
    pub is_connected: bool,
    pub is_connecting: bool,
    pub device_name: String,
    pub device_id: Option<String>,
    pub detected_profile: Option<ProtocolProfile>,
    pub active_profile: ProtocolProfile,
    pub is_unsupported_device: bool,
    pub can_quick_reconnect: bool,
}

impl Default for BleSnapshot {
    fn default() -> Self {
        Self {
            is_connected: false,
            is_connecting: false,
            device_name: String::new(),
            device_id: None,
            detected_profile: None,
            active_profile: ProtocolProfile::Triones,
            is_unsupported_device: false,
            can_quick_reconnect: false,
        }
    }
}

/// Commands sent from the UI/controller to the background Tokio BLE worker.
#[derive(Debug, Clone)]
pub enum BleCommand {
    CheckAdapter,
    StartScan,
    StopScan,
    ConnectDevice(String),
    Reconnect,
    Disconnect,
    SetAutoReconnect(bool),
    SendImmediate {
        bytes: Vec<u8>,
        cancel_pending: bool,
    },
    SendThrottled {
        bytes: Vec<u8>,
    },
    Shutdown,
}

/// Events emitted from the background Tokio BLE worker back to the UI controller.
#[derive(Debug, Clone)]
pub enum BleEvent {
    AdapterStatusChanged(AdapterStatus),
    DevicesUpdated(Vec<DiscoveredDevice>),
    StateChanged(BleSnapshot),
    Connected(BleSnapshot),
    Disconnected {
        unexpected: bool,
        device_name: String,
        can_reconnect: bool,
    },
    ConnectError(String),
    ReconnectError(String),
}

/// Sorts discovered BLE peripherals identically to `js/ui.js`:
/// 1. Known LED strip prefixes first.
/// 2. Named devices before unnamed devices.
/// 3. Case-insensitive alphabetical order by name (falling back to address/ID).
pub fn sort_discovered_devices(devices: &mut [DiscoveredDevice]) {
    devices.sort_by(|a, b| {
        b.is_led
            .cmp(&a.is_led)
            .then_with(|| (!a.name.trim().is_empty()).cmp(&(!b.name.trim().is_empty())).reverse())
            .then_with(|| {
                let ka = if a.name.trim().is_empty() {
                    a.address.to_ascii_lowercase()
                } else {
                    a.name.trim().to_ascii_lowercase()
                };
                let kb = if b.name.trim().is_empty() {
                    b.address.to_ascii_lowercase()
                } else {
                    b.name.trim().to_ascii_lowercase()
                };
                ka.cmp(&kb)
            })
            .then_with(|| a.id.cmp(&b.id))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovered_devices_sorting_prioritizes_led_then_named() {
        let mut list = vec![
            DiscoveredDevice {
                id: "3".into(),
                name: "".into(),
                address: "AA:BB:CC:DD:EE:03".into(),
                is_led: false,
                rssi: None,
            },
            DiscoveredDevice {
                id: "2".into(),
                name: "Keyboard".into(),
                address: "AA:BB:CC:DD:EE:02".into(),
                is_led: false,
                rssi: Some(-60),
            },
            DiscoveredDevice {
                id: "1".into(),
                name: "ELK-BLEDOM".into(),
                address: "AA:BB:CC:DD:EE:01".into(),
                is_led: true,
                rssi: Some(-52),
            },
            DiscoveredDevice {
                id: "4".into(),
                name: "LEDBLE-01".into(),
                address: "AA:BB:CC:DD:EE:04".into(),
                is_led: true,
                rssi: Some(-70),
            },
        ];

        sort_discovered_devices(&mut list);
        assert_eq!(list[0].name, "ELK-BLEDOM");
        assert_eq!(list[1].name, "LEDBLE-01");
        assert_eq!(list[2].name, "Keyboard");
        assert_eq!(list[3].name, "");
    }
}

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::color::{Rgb, scale_rgb_by_brightness};

/// Standard Bluetooth name prefixes shown under the "LED Strips" quick-scan filter.
pub const QUICK_SCAN_NAME_PREFIXES: &[&str] =
    &["LEDBLE", "Triones", "ELK-BLEDOM", "MELK", "QHM", "LED"];

/// Known 16-bit GATT service UUIDs used by RGB BLE LED controllers.
pub const SERVICE_UUIDS_16: &[u16] = &[0xFFE5, 0xFFD5, 0xFFF0, 0xFFE0, 0xAE00];

/// All 6 RGB channel permutations supported by hardware calibration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum ChannelOrder {
    #[default]
    #[serde(rename = "RGB")]
    Rgb,
    #[serde(rename = "RBG")]
    Rbg,
    #[serde(rename = "GRB")]
    Grb,
    #[serde(rename = "GBR")]
    Gbr,
    #[serde(rename = "BRG")]
    Brg,
    #[serde(rename = "BGR")]
    Bgr,
}

impl ChannelOrder {
    pub const ALL: [ChannelOrder; 6] = [
        ChannelOrder::Rgb,
        ChannelOrder::Rbg,
        ChannelOrder::Grb,
        ChannelOrder::Gbr,
        ChannelOrder::Brg,
        ChannelOrder::Bgr,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            ChannelOrder::Rgb => "RGB",
            ChannelOrder::Rbg => "RBG",
            ChannelOrder::Grb => "GRB",
            ChannelOrder::Gbr => "GBR",
            ChannelOrder::Brg => "BRG",
            ChannelOrder::Bgr => "BGR",
        }
    }

    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s.trim().to_ascii_uppercase().as_str() {
            "RGB" => Some(ChannelOrder::Rgb),
            "RBG" => Some(ChannelOrder::Rbg),
            "GRB" => Some(ChannelOrder::Grb),
            "GBR" => Some(ChannelOrder::Gbr),
            "BRG" => Some(ChannelOrder::Brg),
            "BGR" => Some(ChannelOrder::Bgr),
            _ => None,
        }
    }

    /// Reorders `[R, G, B]` bytes according to the calibrated strip channel wiring.
    pub const fn reorder_rgb(self, rgb: Rgb) -> [u8; 3] {
        match self {
            ChannelOrder::Rgb => [rgb.r, rgb.g, rgb.b],
            ChannelOrder::Rbg => [rgb.r, rgb.b, rgb.g],
            ChannelOrder::Grb => [rgb.g, rgb.r, rgb.b],
            ChannelOrder::Gbr => [rgb.g, rgb.b, rgb.r],
            ChannelOrder::Brg => [rgb.b, rgb.r, rgb.g],
            ChannelOrder::Bgr => [rgb.b, rgb.g, rgb.r],
        }
    }
}

/// Supported LED strip BLE GATT protocol profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ProtocolProfile {
    /// Profile A: LEDBLE / Triones (`0xFFD5` / `0xFFE5`, chars `0xFFD9` / `0xFFE9`).
    Triones,
    /// Profile B: ELK-BLEDOM (`0xFFF0`, char `0xFFF3`).
    ElkBledom,
    /// No writable LED control characteristic found.
    Unknown,
}

impl ProtocolProfile {
    pub const fn short_label(self) -> &'static str {
        match self {
            ProtocolProfile::Triones => "LEDBLE / Triones",
            ProtocolProfile::ElkBledom => "ELK-BLEDOM",
            ProtocolProfile::Unknown => "Unknown",
        }
    }

    pub const fn supports_hardware_brightness(self) -> bool {
        matches!(self, ProtocolProfile::ElkBledom)
    }

    /// Returns the active command profile, falling back to Triones when unknown (matching `js/ble.js`).
    pub const fn active_or_default(self) -> Self {
        match self {
            ProtocolProfile::Unknown => ProtocolProfile::Triones,
            other => other,
        }
    }
}

/// Creates a standard 128-bit Bluetooth Base UUID from a 16-bit short UUID.
pub const fn uuid_from_u16(short: u16) -> Uuid {
    Uuid::from_u128(((short as u128) << 96) | 0x0000_0000_0000_1000_8000_0080_5F9B_34FB)
}

/// Extracts the lowercase 4-hex short UUID from a standard Bluetooth Base UUID,
/// or returns the full lowercase hyphenated UUID string for vendor 128-bit UUIDs.
pub fn short_uuid(uuid: Uuid) -> String {
    short_uuid_str(&uuid.hyphenated().to_string())
}

/// Normalizes a UUID string (128-bit Bluetooth Base UUID, `0xXXXX`, or custom UUID).
pub fn short_uuid_str(raw: &str) -> String {
    let s = raw.trim().to_ascii_lowercase();
    if s.len() == 36
        && s.starts_with("0000")
        && s.ends_with("-0000-1000-8000-00805f9b34fb")
        && s[4..8].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return s[4..8].to_string();
    }
    if let Some(rest) = s.strip_prefix("0x")
        && rest.len() == 4
        && rest.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return rest.to_string();
    }
    s
}

/// Returns `true` if a Bluetooth device name matches one of the known LED strip prefixes.
pub fn is_led_controller_name(name: &str) -> bool {
    let upper = name.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return false;
    }
    QUICK_SCAN_NAME_PREFIXES
        .iter()
        .any(|prefix| upper.starts_with(&prefix.to_ascii_uppercase()))
}

/// Metadata for a discovered GATT characteristic (decoupled from btleplug for unit testing).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredChar {
    pub uuid: Uuid,
    pub service_uuid: Uuid,
    pub write: bool,
    pub write_without_response: bool,
}

impl DiscoveredChar {
    pub fn is_writable(&self) -> bool {
        self.write_without_response || self.write
    }
}

/// Metadata for a discovered GATT service and its characteristics.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredService {
    pub uuid: Uuid,
    pub characteristics: Vec<DiscoveredChar>,
}

/// Result of automatic protocol detection over discovered GATT services.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedProtocol {
    pub profile: ProtocolProfile,
    pub service_uuid: Option<Uuid>,
    pub characteristic: Option<DiscoveredChar>,
}

/// Auto-detects the LED strip protocol and target write characteristic (1-to-1 with `js/protocols.js`).
///
/// Detection priority:
/// 1. Profile A (Triones / LEDBLE): services `0xFFD5` / `0xFFE5`, preferring chars `0xFFD9` / `0xFFE9`.
/// 2. Profile B (ELK-BLEDOM): service `0xFFF0`, preferring char `0xFFF3`.
/// 3. Auxiliary fallback (Triones): services `0xFFE0` / `0xAE00`, preferring chars `0xFFE1` / `0xAE01`.
/// 4. Generic fallback (Triones): first writable characteristic in any discovered service.
/// 5. Unknown: no writable characteristic exists.
pub fn detect_protocol_from_services(services: &[DiscoveredService]) -> DetectedProtocol {
    let find_match = |target_services: &[&str], target_chars: &[&str]| -> Option<(Uuid, DiscoveredChar)> {
        for svc in services {
            let svc_short = short_uuid(svc.uuid);
            if !target_services.contains(&svc_short.as_str()) {
                continue;
            }
            for ch in &svc.characteristics {
                if ch.is_writable() && target_chars.contains(&short_uuid(ch.uuid).as_str()) {
                    return Some((svc.uuid, ch.clone()));
                }
            }
            for ch in &svc.characteristics {
                if ch.is_writable() {
                    return Some((svc.uuid, ch.clone()));
                }
            }
        }
        None
    };

    if let Some((svc_uuid, ch)) = find_match(&["ffd5", "ffe5"], &["ffd9", "ffe9"]) {
        return DetectedProtocol {
            profile: ProtocolProfile::Triones,
            service_uuid: Some(svc_uuid),
            characteristic: Some(ch),
        };
    }

    if let Some((svc_uuid, ch)) = find_match(&["fff0"], &["fff3"]) {
        return DetectedProtocol {
            profile: ProtocolProfile::ElkBledom,
            service_uuid: Some(svc_uuid),
            characteristic: Some(ch),
        };
    }

    if let Some((svc_uuid, ch)) = find_match(&["ffe0", "ae00"], &["ffe1", "ae01"]) {
        return DetectedProtocol {
            profile: ProtocolProfile::Triones,
            service_uuid: Some(svc_uuid),
            characteristic: Some(ch),
        };
    }

    for svc in services {
        for ch in &svc.characteristics {
            if ch.is_writable() {
                return DetectedProtocol {
                    profile: ProtocolProfile::Triones,
                    service_uuid: Some(svc.uuid),
                    characteristic: Some(ch.clone()),
                };
            }
        }
    }

    DetectedProtocol {
        profile: ProtocolProfile::Unknown,
        service_uuid: None,
        characteristic: None,
    }
}

/// Builds a Power ON / OFF packet for the given protocol profile.
pub fn build_power_packet(profile: ProtocolProfile, is_on: bool) -> Vec<u8> {
    match profile {
        ProtocolProfile::ElkBledom => {
            if is_on {
                vec![0x7E, 0x00, 0x04, 0xF0, 0x00, 0x01, 0xFF, 0x00, 0xEF]
            } else {
                vec![0x7E, 0x00, 0x04, 0x00, 0x00, 0x00, 0xFF, 0x00, 0xEF]
            }
        }
        ProtocolProfile::Triones | ProtocolProfile::Unknown => {
            if is_on {
                vec![0xCC, 0x23, 0x33]
            } else {
                vec![0xCC, 0x24, 0x33]
            }
        }
    }
}

/// Builds a static RGB color packet.
///
/// - Profile B (ELK-BLEDOM) sends raw channel-reordered RGB (hardware brightness is separate).
/// - Profile A (Triones) software-scales RGB by `brightness` (`0..=100`) before channel reordering.
pub fn build_color_packet(
    profile: ProtocolProfile,
    rgb: Rgb,
    brightness: u8,
    channel_order: ChannelOrder,
) -> Vec<u8> {
    match profile {
        ProtocolProfile::ElkBledom => {
            let [c1, c2, c3] = channel_order.reorder_rgb(rgb);
            vec![0x7E, 0x00, 0x05, 0x03, c1, c2, c3, 0x00, 0xEF]
        }
        ProtocolProfile::Triones | ProtocolProfile::Unknown => {
            let scaled = scale_rgb_by_brightness(rgb, brightness);
            let [c1, c2, c3] = channel_order.reorder_rgb(scaled);
            vec![0x56, c1, c2, c3, 0x00, 0xF0, 0xAA]
        }
    }
}

/// Builds an atomic brightness-scaled RGB packet for smooth dynamic effects on BOTH profiles.
/// Pre-multiplies brightness into RGB so color and brightness change in a single BLE write with zero flicker.
pub fn build_scaled_color_packet(
    profile: ProtocolProfile,
    rgb: Rgb,
    brightness: u8,
    channel_order: ChannelOrder,
) -> Vec<u8> {
    let scaled = scale_rgb_by_brightness(rgb, brightness);
    let [c1, c2, c3] = channel_order.reorder_rgb(scaled);
    match profile {
        ProtocolProfile::ElkBledom => {
            vec![0x7E, 0x00, 0x05, 0x03, c1, c2, c3, 0x00, 0xEF]
        }
        ProtocolProfile::Triones | ProtocolProfile::Unknown => {
            vec![0x56, c1, c2, c3, 0x00, 0xF0, 0xAA]
        }
    }
}

/// Builds a brightness update packet (`0..=100%`).
///
/// - Profile B (ELK-BLEDOM) uses the native brightness opcode (`0x01`).
/// - Profile A (Triones) re-sends the current RGB scaled by brightness.
pub fn build_brightness_packet(
    profile: ProtocolProfile,
    brightness: u8,
    current_rgb: Rgb,
    channel_order: ChannelOrder,
) -> Vec<u8> {
    let val = brightness.min(100);
    match profile {
        ProtocolProfile::ElkBledom => {
            vec![0x7E, 0x00, 0x01, val, 0x00, 0x00, 0x00, 0x00, 0xEF]
        }
        ProtocolProfile::Triones | ProtocolProfile::Unknown => {
            build_color_packet(ProtocolProfile::Triones, current_rgb, val, channel_order)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_packets_match_spec() {
        assert_eq!(
            build_power_packet(ProtocolProfile::Triones, true),
            vec![0xCC, 0x23, 0x33]
        );
        assert_eq!(
            build_power_packet(ProtocolProfile::Triones, false),
            vec![0xCC, 0x24, 0x33]
        );
        assert_eq!(
            build_power_packet(ProtocolProfile::ElkBledom, true),
            vec![0x7E, 0x00, 0x04, 0xF0, 0x00, 0x01, 0xFF, 0x00, 0xEF]
        );
        assert_eq!(
            build_power_packet(ProtocolProfile::ElkBledom, false),
            vec![0x7E, 0x00, 0x04, 0x00, 0x00, 0x00, 0xFF, 0x00, 0xEF]
        );
    }

    #[test]
    fn channel_order_all_six_permutations() {
        let rgb = Rgb::new(10, 20, 30);
        assert_eq!(ChannelOrder::Rgb.reorder_rgb(rgb), [10, 20, 30]);
        assert_eq!(ChannelOrder::Rbg.reorder_rgb(rgb), [10, 30, 20]);
        assert_eq!(ChannelOrder::Grb.reorder_rgb(rgb), [20, 10, 30]);
        assert_eq!(ChannelOrder::Gbr.reorder_rgb(rgb), [20, 30, 10]);
        assert_eq!(ChannelOrder::Brg.reorder_rgb(rgb), [30, 10, 20]);
        assert_eq!(ChannelOrder::Bgr.reorder_rgb(rgb), [30, 20, 10]);
    }

    #[test]
    fn color_brightness_and_scaled_packets() {
        let rgb = Rgb::new(200, 100, 50);

        // Profile A static color scales RGB by brightness
        assert_eq!(
            build_color_packet(ProtocolProfile::Triones, rgb, 50, ChannelOrder::Rgb),
            vec![0x56, 100, 50, 25, 0x00, 0xF0, 0xAA]
        );
        // Profile A with GRB order
        assert_eq!(
            build_color_packet(ProtocolProfile::Triones, rgb, 50, ChannelOrder::Grb),
            vec![0x56, 50, 100, 25, 0x00, 0xF0, 0xAA]
        );
        // Profile A brightness delegates to scaled color packet
        assert_eq!(
            build_brightness_packet(ProtocolProfile::Triones, 50, rgb, ChannelOrder::Bgr),
            vec![0x56, 25, 50, 100, 0x00, 0xF0, 0xAA]
        );

        // Profile B static color ignores brightness (hardware brightness separate)
        assert_eq!(
            build_color_packet(ProtocolProfile::ElkBledom, rgb, 50, ChannelOrder::Rgb),
            vec![0x7E, 0x00, 0x05, 0x03, 200, 100, 50, 0x00, 0xEF]
        );
        // Profile B hardware brightness clamps >100 to 100
        assert_eq!(
            build_brightness_packet(ProtocolProfile::ElkBledom, 85, rgb, ChannelOrder::Rgb),
            vec![0x7E, 0x00, 0x01, 85, 0x00, 0x00, 0x00, 0x00, 0xEF]
        );
        assert_eq!(
            build_brightness_packet(ProtocolProfile::ElkBledom, 150, rgb, ChannelOrder::Rgb),
            vec![0x7E, 0x00, 0x01, 100, 0x00, 0x00, 0x00, 0x00, 0xEF]
        );

        // Atomic scaled packet pre-scales brightness on BOTH Profile A and Profile B
        assert_eq!(
            build_scaled_color_packet(ProtocolProfile::ElkBledom, rgb, 50, ChannelOrder::Brg),
            vec![0x7E, 0x00, 0x05, 0x03, 25, 100, 50, 0x00, 0xEF]
        );
        assert_eq!(
            build_scaled_color_packet(ProtocolProfile::Triones, rgb, 50, ChannelOrder::Brg),
            vec![0x56, 25, 100, 50, 0x00, 0xF0, 0xAA]
        );
    }

    #[test]
    fn uuid_normalization_and_led_name_prefix() {
        assert_eq!(short_uuid(uuid_from_u16(0xFFF0)), "fff0");
        assert_eq!(short_uuid(uuid_from_u16(0xFFD9)), "ffd9");
        assert_eq!(short_uuid_str("0xFFE5"), "ffe5");
        assert_eq!(
            short_uuid_str("0000AE00-0000-1000-8000-00805F9B34FB"),
            "ae00"
        );

        assert!(is_led_controller_name("ELK-BLEDOM"));
        assert!(is_led_controller_name("elk-bledom-12"));
        assert!(is_led_controller_name("Triones:A1B2C3"));
        assert!(is_led_controller_name("LEDBLE-001122"));
        assert!(is_led_controller_name("MELK-OA10"));
        assert!(is_led_controller_name("QHM-1234"));
        assert!(is_led_controller_name("LED Strip"));
        assert!(!is_led_controller_name("AirPods Pro"));
        assert!(!is_led_controller_name("   "));
    }

    #[test]
    fn protocol_detection_priority_and_fallbacks() {
        let mk_char = |svc: u16, ch: u16, w: bool, wnr: bool| DiscoveredChar {
            uuid: uuid_from_u16(ch),
            service_uuid: uuid_from_u16(svc),
            write: w,
            write_without_response: wnr,
        };

        // 1. Profile A (Triones)
        let triones_services = vec![DiscoveredService {
            uuid: uuid_from_u16(0xFFD5),
            characteristics: vec![
                mk_char(0xFFD5, 0xFFD8, false, false),
                mk_char(0xFFD5, 0xFFD9, false, true),
            ],
        }];
        let det = detect_protocol_from_services(&triones_services);
        assert_eq!(det.profile, ProtocolProfile::Triones);
        assert_eq!(det.characteristic.unwrap().uuid, uuid_from_u16(0xFFD9));

        // 2. Profile B (ELK-BLEDOM)
        let elk_services = vec![DiscoveredService {
            uuid: uuid_from_u16(0xFFF0),
            characteristics: vec![mk_char(0xFFF0, 0xFFF3, true, true)],
        }];
        let det = detect_protocol_from_services(&elk_services);
        assert_eq!(det.profile, ProtocolProfile::ElkBledom);
        assert_eq!(det.characteristic.unwrap().uuid, uuid_from_u16(0xFFF3));

        // 3. Auxiliary fallback 0xFFE0 / 0xAE00 -> Triones
        let aux_services = vec![DiscoveredService {
            uuid: uuid_from_u16(0xAE00),
            characteristics: vec![mk_char(0xAE00, 0xAE01, true, false)],
        }];
        let det = detect_protocol_from_services(&aux_services);
        assert_eq!(det.profile, ProtocolProfile::Triones);
        assert_eq!(det.characteristic.unwrap().uuid, uuid_from_u16(0xAE01));

        // 4. Generic writable fallback -> Triones
        let generic_services = vec![DiscoveredService {
            uuid: uuid_from_u16(0x1234),
            characteristics: vec![mk_char(0x1234, 0x5678, false, true)],
        }];
        let det = detect_protocol_from_services(&generic_services);
        assert_eq!(det.profile, ProtocolProfile::Triones);
        assert_eq!(det.characteristic.unwrap().uuid, uuid_from_u16(0x5678));

        // 5. Read-only device -> Unknown
        let ro_services = vec![DiscoveredService {
            uuid: uuid_from_u16(0x1800),
            characteristics: vec![mk_char(0x1800, 0x2A00, false, false)],
        }];
        let det = detect_protocol_from_services(&ro_services);
        assert_eq!(det.profile, ProtocolProfile::Unknown);
        assert!(det.characteristic.is_none());
    }
}

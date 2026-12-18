use serde::{Deserialize, Serialize};

use crate::color::{Rgb, lerp_rgb};

/// Target cadence for atomic BLE frames during dynamic two-color loop (~12.5 FPS).
pub const EFFECT_BLE_INTERVAL_MS: u64 = 80;

/// Color + independent brightness (`1..=100%`) slot for the dynamic ping-pong effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct EffectColorSlot {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub brightness: u8,
}

impl EffectColorSlot {
    pub const fn new(r: u8, g: u8, b: u8, brightness: u8) -> Self {
        Self {
            r,
            g,
            b,
            brightness: if brightness < 1 {
                1
            } else if brightness > 100 {
                100
            } else {
                brightness
            },
        }
    }

    pub const fn rgb(self) -> Rgb {
        Rgb::new(self.r, self.g, self.b)
    }

    pub fn sanitized(self) -> Self {
        Self {
            r: self.r,
            g: self.g,
            b: self.b,
            brightness: self.brightness.clamp(1, 100),
        }
    }
}

/// User-saved favorite two-color ping-pong effect preset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FavoriteEffect {
    pub id: String,
    pub name: String,
    pub color1: EffectColorSlot,
    pub color2: EffectColorSlot,
    pub speed: u8,
}

/// Evaluated sample at a point along the two-color ping-pong cycle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DualSample {
    /// Cosine-eased interpolation factor in `[0.0, 1.0]` (`0.0 = Color 1`, `1.0 = Color 2`).
    pub u: f64,
    pub rgb: Rgb,
    pub brightness: u8,
    /// `true` when transitioning Color 1 -> Color 2 (`phase < 0.5`), `false` for Color 2 -> Color 1.
    pub forward: bool,
}

/// Maps speed slider (`1..=100%`) exponentially to full ping-pong cycle duration (A -> B -> A):
/// - `1%`   -> `18000 ms` (18.0 s)
/// - `55%`  -> `~3522 ms` (~3.5 s)
/// - `100%` -> `900 ms` (0.9 s)
pub fn get_cycle_duration_ms(speed_percent: u8) -> u64 {
    let pct = speed_percent.clamp(1, 100) as f64;
    let ratio: f64 = 900.0 / 18000.0;
    let ms = 18000.0 * ratio.powf((pct - 1.0) / 99.0);
    ms.round() as u64
}

/// Evaluates the smooth cosine ping-pong transition at `phase` in `[0.0, 1.0)`:
/// - `phase = 0.0` -> Color 1 (`u = 0.0`)
/// - `phase = 0.5` -> Color 2 (`u = 1.0`)
/// - `phase = 1.0` -> Color 1 (`u = 0.0`)
pub fn sample_dual_transition(
    color1: EffectColorSlot,
    color2: EffectColorSlot,
    phase: f64,
) -> DualSample {
    let wrapped = ((phase % 1.0) + 1.0) % 1.0;
    let u = 0.5 - 0.5 * (wrapped * std::f64::consts::TAU).cos();
    let rgb = lerp_rgb(color1.rgb(), color2.rgb(), u);
    let b1 = color1.brightness.clamp(1, 100) as f64;
    let b2 = color2.brightness.clamp(1, 100) as f64;
    let brightness = (b1 + (b2 - b1) * u).round().clamp(1.0, 100.0) as u8;
    DualSample {
        u,
        rgb,
        brightness,
        forward: wrapped < 0.5,
    }
}

/// Formats remaining countdown seconds as `MM:SS` or `HH:MM:SS`.
pub fn format_countdown(total_seconds: u64) -> String {
    let hrs = total_seconds / 3600;
    let mins = (total_seconds % 3600) / 60;
    let secs = total_seconds % 60;
    if hrs > 0 {
        format!("{hrs:02}:{mins:02}:{secs:02}")
    } else {
        format!("{mins:02}:{secs:02}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cycle_duration_exponential_bounds_and_monotonicity() {
        assert_eq!(get_cycle_duration_ms(1), 18_000);
        assert_eq!(get_cycle_duration_ms(0), 18_000);
        assert_eq!(get_cycle_duration_ms(100), 900);
        assert_eq!(get_cycle_duration_ms(200), 900);

        let mid = get_cycle_duration_ms(55);
        assert!((3400..=3650).contains(&mid), "unexpected 55% duration: {mid}");

        // Strictly decreasing across 1..=100
        let mut prev = get_cycle_duration_ms(1);
        for s in 2..=100 {
            let cur = get_cycle_duration_ms(s);
            assert!(cur < prev, "speed {s} ({cur}) not faster than {} ({prev})", s - 1);
            prev = cur;
        }
    }

    #[test]
    fn sample_dual_transition_endpoints_midpoint_and_direction() {
        let c1 = EffectColorSlot::new(255, 106, 0, 100);
        let c2 = EffectColorSlot::new(0, 200, 255, 35);

        let s0 = sample_dual_transition(c1, c2, 0.0);
        assert!(s0.u.abs() < 1e-9);
        assert_eq!(s0.rgb, Rgb::new(255, 106, 0));
        assert_eq!(s0.brightness, 100);
        assert!(s0.forward);

        let s25 = sample_dual_transition(c1, c2, 0.25);
        assert!((s25.u - 0.5).abs() < 1e-9);
        assert!((s25.rgb.r as i16 - 128).abs() <= 1);
        assert_eq!(s25.rgb.g, 153);
        assert!((s25.rgb.b as i16 - 128).abs() <= 1);
        assert_eq!(s25.brightness, 68);
        assert!(s25.forward);

        let s50 = sample_dual_transition(c1, c2, 0.5);
        assert!((s50.u - 1.0).abs() < 1e-9);
        assert_eq!(s50.rgb, Rgb::new(0, 200, 255));
        assert_eq!(s50.brightness, 35);
        assert!(!s50.forward);

        let s75 = sample_dual_transition(c1, c2, 0.75);
        assert!((s75.u - 0.5).abs() < 1e-9);
        assert!((s75.rgb.r as i16 - 128).abs() <= 1);
        assert_eq!(s75.rgb.g, 153);
        assert!((s75.rgb.b as i16 - 128).abs() <= 1);
        assert_eq!(s75.brightness, 68);
        assert!(!s75.forward);

        // Wrapping handles values >= 1.0 and negative values cleanly
        let s100 = sample_dual_transition(c1, c2, 1.0);
        assert_eq!(s100.rgb, s0.rgb);
        assert_eq!(s100.brightness, s0.brightness);
    }

    #[test]
    fn countdown_formatting() {
        assert_eq!(format_countdown(0), "00:00");
        assert_eq!(format_countdown(65), "01:05");
        assert_eq!(format_countdown(3599), "59:59");
        assert_eq!(format_countdown(3600), "01:00:00");
        assert_eq!(format_countdown(3661), "01:01:01");
    }
}

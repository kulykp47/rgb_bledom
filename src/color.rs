use serde::{Deserialize, Serialize};

/// 8-bit RGB color triplet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }
}

/// HSV color representation (`h` in `[0, 360)`, `s` and `v` in `[0, 1]`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hsv {
    pub h: f32,
    pub s: f32,
    pub v: f32,
}

/// Formats an RGB color as uppercase `#RRGGBB`.
pub fn rgb_to_hex(rgb: Rgb) -> String {
    format!("#{:02X}{:02X}{:02X}", rgb.r, rgb.g, rgb.b)
}

/// Parses `#RGB`, `RGB`, `#RRGGBB`, or `RRGGBB` into an [`Rgb`] color.
pub fn hex_to_rgb(hex: &str) -> Option<Rgb> {
    let cleaned = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
    let full = match cleaned.len() {
        3 if cleaned.bytes().all(|b| b.is_ascii_hexdigit()) => {
            let mut s = String::with_capacity(6);
            for ch in cleaned.chars() {
                s.push(ch);
                s.push(ch);
            }
            s
        }
        6 if cleaned.bytes().all(|b| b.is_ascii_hexdigit()) => cleaned.to_string(),
        _ => return None,
    };

    let r = u8::from_str_radix(&full[0..2], 16).ok()?;
    let g = u8::from_str_radix(&full[2..4], 16).ok()?;
    let b = u8::from_str_radix(&full[4..6], 16).ok()?;
    Some(Rgb::new(r, g, b))
}

/// Converts HSV (`h` degrees, `s` in `0..=1`, `v` in `0..=1`) to [`Rgb`].
pub fn hsv_to_rgb(h: f32, s: f32, v: f32) -> Rgb {
    let hue = ((h % 360.0) + 360.0) % 360.0;
    let s = s.clamp(0.0, 1.0);
    let v = v.clamp(0.0, 1.0);
    let c = v * s;
    let x = c * (1.0 - (((hue / 60.0) % 2.0) - 1.0).abs());
    let m = v - c;

    let (r1, g1, b1) = if hue < 60.0 {
        (c, x, 0.0)
    } else if hue < 120.0 {
        (x, c, 0.0)
    } else if hue < 180.0 {
        (0.0, c, x)
    } else if hue < 240.0 {
        (0.0, x, c)
    } else if hue < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };

    Rgb::new(
        ((r1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    )
}

/// Converts [`Rgb`] to [`Hsv`].
pub fn rgb_to_hsv(rgb: Rgb) -> Hsv {
    let rn = rgb.r as f32 / 255.0;
    let gn = rgb.g as f32 / 255.0;
    let bn = rgb.b as f32 / 255.0;
    let max = rn.max(gn).max(bn);
    let min = rn.min(gn).min(bn);
    let delta = max - min;

    let mut h = 0.0;
    if delta != 0.0 {
        if (max - rn).abs() < f32::EPSILON {
            h = 60.0 * (((gn - bn) / delta) % 6.0);
        } else if (max - gn).abs() < f32::EPSILON {
            h = 60.0 * ((bn - rn) / delta + 2.0);
        } else {
            h = 60.0 * ((rn - gn) / delta + 4.0);
        }
    }
    if h < 0.0 {
        h += 360.0;
    }

    let s = if max == 0.0 { 0.0 } else { delta / max };
    Hsv { h, s, v: max }
}

/// Linearly interpolates between two RGB colors with `t` in `[0.0, 1.0]`.
pub fn lerp_rgb(c1: Rgb, c2: Rgb, t: f64) -> Rgb {
    let t = t.clamp(0.0, 1.0);
    let interp = |a: u8, b: u8| -> u8 {
        (a as f64 + (b as f64 - a as f64) * t)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    Rgb::new(interp(c1.r, c2.r), interp(c1.g, c2.g), interp(c1.b, c2.b))
}

/// Scales RGB channels proportionally by a `0..=100` brightness percentage.
pub fn scale_rgb_by_brightness(rgb: Rgb, brightness_percent: u8) -> Rgb {
    let factor = brightness_percent.min(100) as f64 / 100.0;
    Rgb::new(
        (rgb.r as f64 * factor).round().clamp(0.0, 255.0) as u8,
        (rgb.g as f64 * factor).round().clamp(0.0, 255.0) as u8,
        (rgb.b as f64 * factor).round().clamp(0.0, 255.0) as u8,
    )
}

/// Computes WCAG relative luminance of an sRGB color in `[0.0, 1.0]`.
pub fn relative_luminance(rgb: Rgb) -> f64 {
    let to_linear = |c: u8| -> f64 {
        let s = c as f64 / 255.0;
        if s <= 0.03928 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * to_linear(rgb.r) + 0.7152 * to_linear(rgb.g) + 0.0722 * to_linear(rgb.b)
}

/// Computes a contrast-safe accent RGB for light theme UI text & solid buttons
/// while preserving the hue of the currently selected LED color (1-to-1 with `js/ui.js`).
pub fn compute_contrast_accent_rgb(rgb: Rgb) -> Rgb {
    let hsv = rgb_to_hsv(rgb);
    if hsv.s < 0.14 || hsv.v < 0.08 {
        // Near-white or near-black: crisp slate so buttons & links stay high-contrast
        return Rgb::new(51, 65, 85);
    }

    let boosted_sat = hsv.s.clamp(0.72, 1.0);
    let mut low: f32 = 0.12;
    let mut high: f32 = hsv.v.max(0.25);
    let mut candidate = hsv_to_rgb(hsv.h, boosted_sat, high);

    if relative_luminance(candidate) <= 0.175 {
        return candidate;
    }

    for _ in 0..12 {
        let mid = (low + high) * 0.5;
        let sample = hsv_to_rgb(hsv.h, boosted_sat, mid);
        if relative_luminance(sample) > 0.175 {
            high = mid;
        } else {
            low = mid;
            candidate = sample;
        }
    }
    candidate
}

/// Maps local pointer coordinates inside a color wheel square to `(hue_deg, saturation)`.
pub fn wheel_coords_to_hsv(x: f32, y: f32, size: f32, padding: f32) -> (f32, f32) {
    let center = size * 0.5;
    let radius = (center - padding).max(1.0);
    let dx = x - center;
    let dy = y - center;
    let dist = (dx * dx + dy * dy).sqrt();
    let clamped = dist.min(radius);

    let mut angle = dy.atan2(dx).to_degrees();
    if angle < 0.0 {
        angle += 360.0;
    }
    (angle, (clamped / radius).clamp(0.0, 1.0))
}

/// Renders an antialiased HSV color wheel into a tightly packed RGBA8 buffer (`px_size * px_size * 4`).
pub fn render_color_wheel_rgba(px_size: u32, padding_px: f32) -> Vec<u8> {
    let size = px_size as usize;
    let mut data = vec![0u8; size * size * 4];
    let cx = px_size as f32 * 0.5;
    let cy = px_size as f32 * 0.5;
    let radius = (cx - padding_px).max(1.0);

    for y in 0..size {
        let dy = y as f32 - cy;
        for x in 0..size {
            let dx = x as f32 - cx;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= radius + 1.0 {
                let sat = (dist / radius).min(1.0);
                let mut angle = dy.atan2(dx).to_degrees();
                if angle < 0.0 {
                    angle += 360.0;
                }
                let rgb = hsv_to_rgb(angle, sat, 1.0);
                let alpha = if dist > radius {
                    (1.0 - (dist - radius)).clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let idx = (y * size + x) * 4;
                data[idx] = rgb.r;
                data[idx + 1] = rgb.g;
                data[idx + 2] = rgb.b;
                data[idx + 3] = (alpha * 255.0).round() as u8;
            }
        }
    }

    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_roundtrip_and_shorthand() {
        assert_eq!(hex_to_rgb("#FF9E2C"), Some(Rgb::new(255, 158, 44)));
        assert_eq!(hex_to_rgb("ff9e2c"), Some(Rgb::new(255, 158, 44)));
        assert_eq!(hex_to_rgb("  #0f8 "), Some(Rgb::new(0, 255, 136)));
        assert_eq!(hex_to_rgb("abc"), Some(Rgb::new(170, 187, 204)));
        assert_eq!(hex_to_rgb("#GGGGGG"), None);
        assert_eq!(hex_to_rgb("#1234"), None);
        assert_eq!(rgb_to_hex(Rgb::new(255, 158, 44)), "#FF9E2C");
        assert_eq!(rgb_to_hex(Rgb::new(0, 15, 16)), "#000F10");
    }

    #[test]
    fn hsv_rgb_conversions() {
        let samples = [
            Rgb::new(255, 0, 0),
            Rgb::new(0, 255, 0),
            Rgb::new(0, 0, 255),
            Rgb::new(255, 158, 44),
            Rgb::new(0, 200, 255),
            Rgb::new(255, 255, 255),
            Rgb::new(0, 0, 0),
        ];
        for rgb in samples {
            let hsv = rgb_to_hsv(rgb);
            let back = hsv_to_rgb(hsv.h, hsv.s, hsv.v);
            assert!(
                (rgb.r as i16 - back.r as i16).abs() <= 1
                    && (rgb.g as i16 - back.g as i16).abs() <= 1
                    && (rgb.b as i16 - back.b as i16).abs() <= 1,
                "roundtrip mismatch: {rgb:?} -> {hsv:?} -> {back:?}"
            );
        }
    }

    #[test]
    fn contrast_accent_darkens_bright_colors_for_light_theme() {
        // Near-white and near-black fall back to slate
        assert_eq!(
            compute_contrast_accent_rgb(Rgb::new(255, 255, 255)),
            Rgb::new(51, 65, 85)
        );
        assert_eq!(
            compute_contrast_accent_rgb(Rgb::new(10, 10, 10)),
            Rgb::new(51, 65, 85)
        );

        // Bright yellow, cyan, orange, green must be darkened to luminance <= 0.175
        for bright in [
            Rgb::new(255, 255, 0),
            Rgb::new(0, 255, 255),
            Rgb::new(255, 158, 44),
            Rgb::new(0, 230, 118),
        ] {
            let safe = compute_contrast_accent_rgb(bright);
            assert!(
                relative_luminance(safe) <= 0.1751,
                "accent {safe:?} for {bright:?} still too bright: {}",
                relative_luminance(safe)
            );
        }
    }

    #[test]
    fn wheel_rgba_buffer_has_expected_center_and_corners() {
        let buf = render_color_wheel_rgba(64, 4.0);
        assert_eq!(buf.len(), 64 * 64 * 4);
        // Corner (0, 0) is outside radius -> fully transparent
        assert_eq!(buf[3], 0);
        // Center (32, 32) is white (sat = 0, v = 1) and opaque
        let center_idx = (32 * 64 + 32) * 4;
        assert_eq!(&buf[center_idx..center_idx + 4], &[255, 255, 255, 255]);
    }
}

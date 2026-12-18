use std::fs;
use std::path::{Path, PathBuf};

use directories::BaseDirs;
use serde::{Deserialize, Serialize};

use crate::color::Rgb;
use crate::effects::{EffectColorSlot, FavoriteEffect};
use crate::i18n::LanguageMode;
use crate::protocols::ChannelOrder;

pub const DEFAULT_WINDOW_WIDTH: u32 = 1080;
pub const DEFAULT_WINDOW_HEIGHT: u32 = 800;
pub const MIN_WINDOW_WIDTH: u32 = 760;
pub const MIN_WINDOW_HEIGHT: u32 = 600;

/// User-selected application theme preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

/// Resolved concrete theme applied to the UI and Windows DWM titlebar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolvedTheme {
    Light,
    Dark,
}

/// One of the 8 quick-access color presets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresetColor {
    pub id: String,
    pub name: String,
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl PresetColor {
    pub fn rgb(&self) -> Rgb {
        Rgb::new(self.r, self.g, self.b)
    }
}

/// The 8 default presets (exact 1-to-1 match with `js/ui.js`).
pub fn default_presets() -> Vec<PresetColor> {
    vec![
        PresetColor {
            id: "warm-white".into(),
            name: "Тёплый белый".into(),
            r: 255,
            g: 214,
            b: 153,
        },
        PresetColor {
            id: "cool-white".into(),
            name: "Холодный белый".into(),
            r: 224,
            g: 240,
            b: 255,
        },
        PresetColor {
            id: "red".into(),
            name: "Красный".into(),
            r: 255,
            g: 42,
            b: 42,
        },
        PresetColor {
            id: "orange".into(),
            name: "Оранжевый".into(),
            r: 255,
            g: 138,
            b: 0,
        },
        PresetColor {
            id: "green".into(),
            name: "Зелёный".into(),
            r: 0,
            g: 230,
            b: 118,
        },
        PresetColor {
            id: "cyan".into(),
            name: "Голубой".into(),
            r: 0,
            g: 212,
            b: 255,
        },
        PresetColor {
            id: "blue".into(),
            name: "Синий".into(),
            r: 41,
            g: 98,
            b: 255,
        },
        PresetColor {
            id: "violet".into(),
            name: "Фиолетовый".into(),
            r: 170,
            g: 0,
            b: 255,
        },
    ]
}

/// Returns `true` if `id` is one of the 8 built-in localized preset identifiers.
pub fn is_default_preset_id(id: &str) -> bool {
    matches!(
        id,
        "warm-white" | "cool-white" | "red" | "orange" | "green" | "cyan" | "blue" | "violet"
    )
}

/// Persisted window geometry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub maximized: bool,
}

/// Screen work area rectangle in physical/virtual screen coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkArea {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Validated initial window size and optional position.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedWindowBounds {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// Validates saved window geometry against available display work areas (1-to-1 with `electron/main.js`).
pub fn resolve_initial_window_bounds(
    saved: Option<&WindowBounds>,
    work_areas: &[WorkArea],
) -> ResolvedWindowBounds {
    let Some(saved) = saved else {
        return ResolvedWindowBounds {
            x: None,
            y: None,
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            maximized: false,
        };
    };

    let width = if saved.width >= MIN_WINDOW_WIDTH && saved.width <= 7680 {
        saved.width
    } else {
        DEFAULT_WINDOW_WIDTH
    };
    let height = if saved.height >= MIN_WINDOW_HEIGHT && saved.height <= 4320 {
        saved.height
    } else {
        DEFAULT_WINDOW_HEIGHT
    };

    let w_i32 = width as i32;
    let h_i32 = height as i32;

    let visible = if work_areas.is_empty() {
        // When display enumeration is unavailable, accept plausible non-negative coordinates
        saved.x >= -100 && saved.y >= -100 && saved.x <= 4000 && saved.y <= 3000
    } else {
        work_areas.iter().any(|area| {
            saved.x + w_i32 > area.x + 80
                && saved.x < area.x + area.width - 80
                && saved.y + h_i32 > area.y + 60
                && saved.y < area.y + area.height - 60
        })
    };

    ResolvedWindowBounds {
        x: visible.then_some(saved.x),
        y: visible.then_some(saved.y),
        width,
        height,
        maximized: saved.maximized,
    }
}

/// Complete persisted application configuration stored at `%APPDATA%\RGB BLEDOM\config.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub rgb: Rgb,
    pub brightness: u8,
    pub speed: u8,
    pub channel_order: ChannelOrder,
    pub effect_color1: EffectColorSlot,
    pub effect_color2: EffectColorSlot,
    pub favorite_effects: Vec<FavoriteEffect>,
    pub presets: Vec<PresetColor>,
    pub theme: ThemeMode,
    pub language: LanguageMode,
    pub auto_reconnect: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowBounds>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            rgb: Rgb::new(255, 158, 44),
            brightness: 85,
            speed: 55,
            channel_order: ChannelOrder::Rgb,
            effect_color1: EffectColorSlot::new(255, 106, 0, 100),
            effect_color2: EffectColorSlot::new(0, 200, 255, 35),
            favorite_effects: Vec::new(),
            presets: default_presets(),
            theme: ThemeMode::System,
            language: LanguageMode::System,
            auto_reconnect: true,
            window: None,
        }
    }
}

impl AppConfig {
    /// Clamps and sanitizes all fields after deserialization so malformed values never break the UI.
    pub fn sanitize(&mut self) {
        self.brightness = self.brightness.clamp(1, 100);
        self.speed = self.speed.clamp(1, 100);
        self.effect_color1 = self.effect_color1.sanitized();
        self.effect_color2 = self.effect_color2.sanitized();

        let defaults = default_presets();
        if self.presets.len() != 8 {
            self.presets = defaults;
        } else {
            for (i, preset) in self.presets.iter_mut().enumerate() {
                if preset.id.trim().is_empty() {
                    preset.id = defaults[i].id.clone();
                }
                if preset.name.trim().is_empty() {
                    preset.name = defaults[i].name.clone();
                }
            }
        }

        let mut clean_favs = Vec::with_capacity(self.favorite_effects.len());
        for (idx, mut fav) in self.favorite_effects.drain(..).enumerate() {
            let trimmed: String = fav.name.trim().chars().take(36).collect();
            if trimmed.is_empty() {
                continue;
            }
            fav.name = trimmed;
            if fav.id.trim().is_empty() {
                fav.id = format!("fx_restored_{idx}");
            }
            fav.color1 = fav.color1.sanitized();
            fav.color2 = fav.color2.sanitized();
            fav.speed = fav.speed.clamp(1, 100);
            clean_favs.push(fav);
        }
        self.favorite_effects = clean_favs;
    }

    /// Returns `%APPDATA%\RGB BLEDOM\config.json` on Windows (and `$XDG_CONFIG_HOME/RGB BLEDOM/config.json` on Linux).
    pub fn default_config_path() -> Option<PathBuf> {
        BaseDirs::new().map(|dirs| dirs.config_dir().join("RGB BLEDOM").join("config.json"))
    }

    /// Loads config from `path`, falling back cleanly to [`AppConfig::default()`] if absent or invalid.
    pub fn load_from_path(path: &Path) -> Self {
        let Ok(raw) = fs::read_to_string(path) else {
            return Self::default();
        };
        let Ok(mut parsed) = serde_json::from_str::<Self>(&raw) else {
            return Self::default();
        };
        parsed.sanitize();
        parsed
    }

    /// Atomically writes config JSON to `path` via `<path>.tmp` + rename.
    pub fn save_to_path(&self, path: &Path) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp_path = tmp_path_for(path);
        let serialized = serde_json::to_string_pretty(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;

        if let Err(err) = fs::write(&tmp_path, serialized) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
        if let Err(err) = fs::rename(&tmp_path, path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }
        Ok(())
    }

    /// Deletes both `config.json` and any leftover `config.json.tmp`.
    pub fn clear_at_path(path: &Path) -> std::io::Result<()> {
        let tmp_path = tmp_path_for(path);
        if path.exists() {
            fs::remove_file(path)?;
        }
        if tmp_path.exists() {
            fs::remove_file(&tmp_path)?;
        }
        Ok(())
    }
}

fn tmp_path_for(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".tmp");
    PathBuf::from(os)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_save_load_and_clear_roundtrip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("RGB BLEDOM").join("config.json");

        let mut cfg = AppConfig {
            rgb: Rgb::new(12, 34, 56),
            brightness: 77,
            speed: 91,
            channel_order: ChannelOrder::Grb,
            theme: ThemeMode::Light,
            language: LanguageMode::En,
            auto_reconnect: false,
            ..Default::default()
        };
        cfg.favorite_effects.push(FavoriteEffect {
            id: "fx_1".into(),
            name: "Sunset".into(),
            color1: EffectColorSlot::new(255, 80, 0, 90),
            color2: EffectColorSlot::new(120, 0, 255, 25),
            speed: 40,
        });
        cfg.window = Some(WindowBounds {
            x: 120,
            y: 80,
            width: 1120,
            height: 820,
            maximized: false,
        });

        cfg.save_to_path(&path).expect("save config");
        assert!(path.exists());
        assert!(!tmp_path_for(&path).exists());

        let loaded = AppConfig::load_from_path(&path);
        assert_eq!(loaded, cfg);

        // Clear removes config file cleanly
        AppConfig::clear_at_path(&path).expect("clear config");
        assert!(!path.exists());
        assert_eq!(AppConfig::load_from_path(&path), AppConfig::default());
    }

    #[test]
    fn config_sanitizes_corrupt_and_out_of_range_json() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("config.json");

        // Corrupt JSON -> defaults
        fs::write(&path, "{ not valid json").unwrap();
        assert_eq!(AppConfig::load_from_path(&path), AppConfig::default());

        // Out-of-range values & bad presets -> sanitized safely
        fs::write(
            &path,
            r#"{
              "brightness": 0,
              "speed": 250,
              "effectColor1": { "r": 10, "g": 20, "b": 30, "brightness": 0 },
              "presets": [],
              "favoriteEffects": [
                { "id": "", "name": "   ", "color1": {"r":1,"g":2,"b":3,"brightness":50}, "color2": {"r":4,"g":5,"b":6,"brightness":50}, "speed": 50 },
                { "id": "", "name": "  Long name 1234567890123456789012345678901234567890  ", "color1": {"r":1,"g":2,"b":3,"brightness":200}, "color2": {"r":4,"g":5,"b":6,"brightness":0}, "speed": 0 }
              ]
            }"#,
        )
        .unwrap();

        let loaded = AppConfig::load_from_path(&path);
        assert_eq!(loaded.brightness, 1);
        assert_eq!(loaded.speed, 100);
        assert_eq!(loaded.effect_color1.brightness, 1);
        assert_eq!(loaded.presets.len(), 8);
        assert_eq!(loaded.favorite_effects.len(), 1);
        assert_eq!(loaded.favorite_effects[0].name.chars().count(), 36);
        assert_eq!(loaded.favorite_effects[0].color1.brightness, 100);
        assert_eq!(loaded.favorite_effects[0].color2.brightness, 1);
        assert_eq!(loaded.favorite_effects[0].speed, 1);
    }

    #[test]
    fn window_bounds_checks_visible_work_area() {
        let screens = [WorkArea {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];

        // On-screen saved bounds preserved
        let saved = WindowBounds {
            x: 100,
            y: 120,
            width: 1100,
            height: 780,
            maximized: true,
        };
        let resolved = resolve_initial_window_bounds(Some(&saved), &screens);
        assert_eq!(resolved.x, Some(100));
        assert_eq!(resolved.y, Some(120));
        assert_eq!(resolved.width, 1100);
        assert_eq!(resolved.height, 780);
        assert!(resolved.maximized);

        // Off-screen (e.g. disconnected second monitor) resets x/y to None
        let offscreen = WindowBounds {
            x: 3200,
            y: 200,
            width: 900,
            height: 700,
            maximized: false,
        };
        let resolved = resolve_initial_window_bounds(Some(&offscreen), &screens);
        assert_eq!(resolved.x, None);
        assert_eq!(resolved.y, None);
        assert_eq!(resolved.width, 900);
        assert_eq!(resolved.height, 700);

        // Too-small saved bounds fall back to defaults
        let tiny = WindowBounds {
            x: 50,
            y: 50,
            width: 200,
            height: 100,
            maximized: false,
        };
        let resolved = resolve_initial_window_bounds(Some(&tiny), &screens);
        assert_eq!(resolved.width, DEFAULT_WINDOW_WIDTH);
        assert_eq!(resolved.height, DEFAULT_WINDOW_HEIGHT);
    }
}

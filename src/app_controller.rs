use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use slint::{
    CloseRequestResponse, Color, ComponentHandle, Image, LogicalSize, Model, ModelRc,
    PhysicalPosition, Rgba8Pixel, SharedPixelBuffer, SharedString, Timer, VecModel, Weak,
};
use tokio::sync::{Notify, mpsc};

use crate::ble::manager::run_ble_worker;
use crate::ble::{AdapterStatus, BleCommand, BleEvent, BleSnapshot, DiscoveredDevice};
use crate::color::{
    Rgb, compute_contrast_accent_rgb, hex_to_rgb, hsv_to_rgb, render_color_wheel_rgba, rgb_to_hex,
    rgb_to_hsv, scale_rgb_by_brightness, wheel_coords_to_hsv,
};
use crate::config::{
    AppConfig, ResolvedTheme, ThemeMode, WindowBounds, default_presets,
    resolve_initial_window_bounds,
};
use crate::effects::{
    EFFECT_BLE_INTERVAL_MS, EffectColorSlot, FavoriteEffect, format_countdown,
    get_cycle_duration_ms, sample_dual_transition,
};
use crate::i18n::{Language, LanguageMode, preset_display_name, resolve_language, tr, tr_fmt};
use crate::platform;
use crate::protocols::{
    ChannelOrder, ProtocolProfile, build_brightness_packet, build_color_packet, build_power_packet,
    build_scaled_color_packet,
};

slint::include_modules!();

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToastKind {
    Info = 0,
    Success = 1,
    Warn = 2,
    Error = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActiveSlotPicker {
    Slot1,
    Slot2,
}

#[derive(Debug)]
struct EffectShared {
    running: bool,
    color1: EffectColorSlot,
    color2: EffectColorSlot,
    speed: u8,
    channel_order: ChannelOrder,
    ble_connected: bool,
    ble_profile: ProtocolProfile,
    phase: f64,
    last_ble_key: String,
}

#[derive(Debug)]
struct SleepTimerShared {
    deadline: Option<Instant>,
}

struct AppState {
    config_path: Option<PathBuf>,
    config: AppConfig,
    config_cleared: bool,

    power: bool,
    effect_mode: bool,
    preset_edit_mode: bool,
    selected_favorite_id: Option<String>,

    os_theme: ResolvedTheme,
    resolved_theme: ResolvedTheme,
    resolved_lang: Language,

    ble_snapshot: BleSnapshot,
    adapter_status: AdapterStatus,
    ble_picker_open: bool,
    ble_picker_filter_all: bool,
    ble_picker_connecting_target: Option<String>,
    discovered_devices: Vec<DiscoveredDevice>,
    last_disconnected_name: String,

    slot_picker_target: Option<ActiveSlotPicker>,
    slot_picker_rgb: Rgb,

    next_toast_id: i32,
    toasts: Rc<VecModel<ToastItem>>,
    presets_model: Rc<VecModel<PresetItem>>,

    ble_cmd_tx: mpsc::UnboundedSender<BleCommand>,
    effect_shared: Arc<Mutex<EffectShared>>,
    effect_notify: Arc<Notify>,
    timer_shared: Arc<Mutex<SleepTimerShared>>,
    timer_notify: Arc<Notify>,
}

fn to_slint_color(rgb: Rgb) -> Color {
    Color::from_rgb_u8(rgb.r, rgb.g, rgb.b)
}

fn create_cached_wheel_image() -> Image {
    let px = 520u32; // 260px @ 2x HiDPI
    let rgba = render_color_wheel_rgba(px, 32.0);
    let buffer = SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(&rgba, px, px);
    Image::from_rgba8(buffer)
}

fn theme_mode_to_int(mode: ThemeMode) -> i32 {
    match mode {
        ThemeMode::System => 0,
        ThemeMode::Light => 1,
        ThemeMode::Dark => 2,
    }
}

fn theme_mode_from_int(v: i32) -> ThemeMode {
    match v {
        1 => ThemeMode::Light,
        2 => ThemeMode::Dark,
        _ => ThemeMode::System,
    }
}

fn lang_mode_to_int(mode: LanguageMode) -> i32 {
    match mode {
        LanguageMode::System => 0,
        LanguageMode::Ru => 1,
        LanguageMode::En => 2,
    }
}

fn lang_mode_from_int(v: i32) -> LanguageMode {
    match v {
        1 => LanguageMode::Ru,
        2 => LanguageMode::En,
        _ => LanguageMode::System,
    }
}

impl AppState {
    fn save_config(&mut self) {
        self.config_cleared = false;
        if let Some(path) = self.config_path.as_ref() {
            let _ = self.config.save_to_path(path);
        }
    }

    fn show_toast(&mut self, app: &AppWindow, message: String, kind: ToastKind, duration_ms: u64) {
        let id = self.next_toast_id;
        self.next_toast_id = self.next_toast_id.wrapping_add(1);
        self.toasts.push(ToastItem {
            id,
            message: message.into(),
            kind: kind as i32,
        });
        // Keep stack compact (max 4 visible toasts)
        while self.toasts.row_count() > 4 {
            self.toasts.remove(0);
        }
        app.set_toasts(ModelRc::from(self.toasts.clone()));

        let toasts = self.toasts.clone();
        Timer::single_shot(Duration::from_millis(duration_ms), move || {
            for idx in 0..toasts.row_count() {
                if let Some(item) = toasts.row_data(idx)
                    && item.id == id
                {
                    toasts.remove(idx);
                    break;
                }
            }
        });
    }

    fn send_ble_immediate(&self, bytes: Vec<u8>, cancel_pending: bool) {
        if !self.ble_snapshot.is_connected {
            return;
        }
        let _ = self.ble_cmd_tx.send(BleCommand::SendImmediate {
            bytes,
            cancel_pending,
        });
    }

    fn send_ble_throttled(&self, bytes: Vec<u8>) {
        if !self.ble_snapshot.is_connected {
            return;
        }
        let _ = self.ble_cmd_tx.send(BleCommand::SendThrottled { bytes });
    }

    fn send_power(&self, is_on: bool) {
        if !self.ble_snapshot.is_connected {
            return;
        }
        let pkt = build_power_packet(self.ble_snapshot.active_profile, is_on);
        self.send_ble_immediate(pkt, true);
    }

    fn send_current_color(&self, throttled: bool) {
        if !self.ble_snapshot.is_connected {
            return;
        }
        let pkt = build_color_packet(
            self.ble_snapshot.active_profile,
            self.config.rgb,
            self.config.brightness,
            self.config.channel_order,
        );
        if throttled {
            self.send_ble_throttled(pkt);
        } else {
            self.send_ble_immediate(pkt, true);
        }
    }

    fn send_current_brightness(&self, throttled: bool) {
        if !self.ble_snapshot.is_connected {
            return;
        }
        let pkt = build_brightness_packet(
            self.ble_snapshot.active_profile,
            self.config.brightness,
            self.config.rgb,
            self.config.channel_order,
        );
        if throttled {
            self.send_ble_throttled(pkt);
        } else {
            self.send_ble_immediate(pkt, true);
        }
    }

    fn prepare_ble_for_dual_effect(&self) {
        if !self.ble_snapshot.is_connected {
            return;
        }
        if self.ble_snapshot.active_profile == ProtocolProfile::ElkBledom {
            let pkt = build_brightness_packet(
                ProtocolProfile::ElkBledom,
                100,
                self.config.effect_color1.rgb(),
                self.config.channel_order,
            );
            self.send_ble_immediate(pkt, true);
        }
    }

    fn sync_effect_shared(&self, reset_phase: bool, clear_dedup: bool) {
        if let Ok(mut shared) = self.effect_shared.lock() {
            shared.running = self.effect_mode && self.power;
            shared.color1 = self.config.effect_color1;
            shared.color2 = self.config.effect_color2;
            shared.speed = self.config.speed;
            shared.channel_order = self.config.channel_order;
            shared.ble_connected = self.ble_snapshot.is_connected;
            shared.ble_profile = self.ble_snapshot.active_profile;
            if reset_phase {
                shared.phase = 0.0;
            }
            if clear_dedup {
                shared.last_ble_key.clear();
            }
        }
        self.effect_notify.notify_one();
    }

    fn apply_ambient_output(&self, app: &AppWindow, rgb: Rgb, brightness: u8, is_on: bool) {
        let safe = compute_contrast_accent_rgb(rgb);
        let bright_ratio = if is_on {
            (brightness as f32 / 100.0).max(0.15)
        } else {
            0.0
        };
        let strip_level = if is_on {
            (brightness as f32 / 100.0).clamp(0.0, 1.0)
        } else {
            0.0
        };

        let theme = app.global::<Theme>();
        theme.set_led_color(to_slint_color(rgb));
        theme.set_led_safe_color(to_slint_color(safe));
        theme.set_led_brightness(bright_ratio);
        theme.set_led_active(is_on);

        app.set_strip_color(to_slint_color(rgb));
        app.set_strip_level(strip_level);
        app.set_strip_on(is_on);
    }

    fn apply_theme(&mut self, app: &AppWindow) {
        self.resolved_theme = match self.config.theme {
            ThemeMode::System => self.os_theme,
            ThemeMode::Light => ResolvedTheme::Light,
            ThemeMode::Dark => ResolvedTheme::Dark,
        };
        let is_light = self.resolved_theme == ResolvedTheme::Light;
        app.global::<Theme>().set_is_light(is_light);
        app.set_theme_mode(theme_mode_to_int(self.config.theme));
        platform::apply_window_theme(app.window(), self.resolved_theme);
        self.refresh_settings_hints(app);
    }

    fn apply_language(&mut self, app: &AppWindow) {
        self.resolved_lang = resolve_language(self.config.language);
        let lang = self.resolved_lang;
        let s = app.global::<Strings>();

        s.set_doc_title(tr(lang, "doc.title").into());
        s.set_brand_subtitle(tr(lang, "brand.subtitle").into());
        s.set_btn_connect(tr(lang, "header.btn.connect").into());
        s.set_btn_all_ble(tr(lang, "header.btn.allBle").into());
        s.set_btn_disconnect(tr(lang, "header.btn.disconnect").into());
        s.set_btn_settings(tr(lang, "header.btn.settings").into());
        s.set_adapter_retry(tr(lang, "adapter.retry").into());
        s.set_reconnect_title(tr(lang, "reconnect.title").into());
        s.set_reconnect_btn(tr(lang, "reconnect.btnReconnect").into());
        s.set_reconnect_dismiss(tr(lang, "reconnect.btnDismiss").into());
        s.set_unsupported_title(tr(lang, "unsupported.title").into());
        s.set_unsupported_body(tr(lang, "unsupported.body").into());
        s.set_strip_title(tr(lang, "strip.title").into());

        s.set_light_title(tr(lang, "light.title").into());
        s.set_light_subtitle(tr(lang, "light.subtitle").into());
        s.set_light_power_on(tr(lang, "light.powerOn").into());
        s.set_light_power_off(tr(lang, "light.powerOff").into());
        s.set_light_brightness(tr(lang, "light.brightness").into());
        s.set_light_presets(tr(lang, "light.presets").into());
        s.set_light_preset_edit(tr(lang, "light.presetEdit").into());
        s.set_light_preset_done(tr(lang, "light.presetDone").into());
        s.set_light_preset_reset(tr(lang, "light.presetReset").into());
        s.set_light_preset_edit_hint(tr(lang, "light.presetEditHint").into());
        s.set_light_preset_save_badge(tr(lang, "light.presetSaveBadge").into());

        s.set_effects_title(tr(lang, "effects.title").into());
        s.set_effects_subtitle(tr(lang, "effects.subtitle").into());
        s.set_effects_start(tr(lang, "effects.start").into());
        s.set_effects_stop(tr(lang, "effects.stop").into());
        s.set_effects_color1(tr(lang, "effects.color1").into());
        s.set_effects_color2(tr(lang, "effects.color2").into());
        s.set_effects_from_wheel(tr(lang, "effects.fromWheel").into());
        s.set_effects_brightness1(tr(lang, "effects.brightness1").into());
        s.set_effects_brightness2(tr(lang, "effects.brightness2").into());
        s.set_effects_speed(tr(lang, "effects.speed").into());
        s.set_effects_favorites(tr(lang, "effects.favorites").into());
        s.set_effects_add_favorite(tr(lang, "effects.addFavorite").into());
        s.set_effects_fav_placeholder(tr(lang, "effects.favNamePlaceholder").into());
        s.set_effects_save(tr(lang, "effects.save").into());
        s.set_effects_cancel(tr(lang, "effects.cancel").into());
        s.set_effects_fav_empty(tr(lang, "effects.favEmpty").into());

        s.set_color_picker_done(tr(lang, "colorPicker.done").into());
        s.set_color_picker_cancel(tr(lang, "colorPicker.cancel").into());

        s.set_calibration_title(tr(lang, "calibration.title").into());
        s.set_calibration_subtitle(tr(lang, "calibration.subtitle").into());
        s.set_calibration_note(tr(lang, "calibration.note").into());

        s.set_timer_title(tr(lang, "timer.title").into());
        s.set_timer_subtitle(tr(lang, "timer.subtitle").into());
        s.set_timer_min15(tr(lang, "timer.min15").into());
        s.set_timer_min30(tr(lang, "timer.min30").into());
        s.set_timer_min60(tr(lang, "timer.min60").into());
        s.set_timer_custom_placeholder(tr(lang, "timer.customPlaceholder").into());
        s.set_timer_start(tr(lang, "timer.start").into());
        s.set_timer_remaining(tr(lang, "timer.remaining").into());
        s.set_timer_cancel(tr(lang, "timer.cancel").into());

        s.set_ble_picker_title(tr(lang, "blePicker.title").into());
        s.set_ble_picker_tab_quick(tr(lang, "blePicker.tabQuick").into());
        s.set_ble_picker_tab_all(tr(lang, "blePicker.tabAll").into());
        s.set_ble_picker_footer_hint(tr(lang, "blePicker.footerHint").into());
        s.set_ble_picker_cancel(tr(lang, "blePicker.cancel").into());
        s.set_ble_picker_select(tr(lang, "blePicker.select").into());

        s.set_settings_title(tr(lang, "settings.title").into());
        s.set_settings_subtitle(tr(lang, "settings.subtitle").into());
        s.set_settings_close(tr(lang, "settings.close").into());
        s.set_settings_theme_label(tr(lang, "settings.themeLabel").into());
        s.set_settings_theme_system(tr(lang, "settings.themeSystem").into());
        s.set_settings_theme_light(tr(lang, "settings.themeLight").into());
        s.set_settings_theme_dark(tr(lang, "settings.themeDark").into());
        s.set_settings_lang_label(tr(lang, "settings.langLabel").into());
        s.set_settings_lang_system(tr(lang, "settings.langSystem").into());
        s.set_settings_lang_ru(tr(lang, "settings.langRu").into());
        s.set_settings_lang_en(tr(lang, "settings.langEn").into());
        s.set_settings_auto_reconnect_label(tr(lang, "settings.autoReconnectLabel").into());
        s.set_settings_auto_reconnect_desc(tr(lang, "settings.autoReconnectDesc").into());
        s.set_settings_config_label(tr(lang, "settings.configLabel").into());
        s.set_settings_config_desc(tr(lang, "settings.configDescDesktop").into());
        s.set_settings_clear_btn(tr(lang, "settings.clearBtn").into());
        s.set_settings_clear_confirm_text(tr(lang, "settings.clearConfirmText").into());
        s.set_settings_clear_cancel(tr(lang, "settings.clearConfirmCancel").into());
        s.set_settings_clear_yes(tr(lang, "settings.clearConfirmYes").into());
        s.set_settings_version_tag(
            tr_fmt(lang, "settings.versionTag", &[("version", APP_VERSION)]).into(),
        );

        app.set_language_mode(lang_mode_to_int(self.config.language));
        self.refresh_settings_hints(app);
        self.refresh_adapter_banner(app);
        self.refresh_reconnect_banner_copy(app);
        self.refresh_ble_ui(app);
        self.refresh_static_ui(app, true);
        self.refresh_presets_ui(app);
        self.refresh_effects_ui(app, true);
        self.refresh_favorites_ui(app);
        self.refresh_ble_picker_ui(app);
    }

    fn refresh_settings_hints(&self, app: &AppWindow) {
        let lang = self.resolved_lang;
        let s = app.global::<Strings>();

        let theme_hint = match self.config.theme {
            ThemeMode::System => match self.resolved_theme {
                ResolvedTheme::Light => tr(lang, "settings.themeHintSystemLight"),
                ResolvedTheme::Dark => tr(lang, "settings.themeHintSystemDark"),
            },
            ThemeMode::Light => tr(lang, "settings.themeHintLight"),
            ThemeMode::Dark => tr(lang, "settings.themeHintDark"),
        };
        s.set_settings_theme_hint(theme_hint.into());

        let lang_hint = match self.config.language {
            LanguageMode::System => match self.resolved_lang {
                Language::Ru => tr(lang, "settings.langHintSystemRu"),
                Language::En => tr(lang, "settings.langHintSystemEn"),
            },
            LanguageMode::Ru => tr(lang, "settings.langHintRu"),
            LanguageMode::En => tr(lang, "settings.langHintEn"),
        };
        s.set_settings_lang_hint(lang_hint.into());

        app.set_auto_reconnect(self.config.auto_reconnect);
    }

    fn refresh_adapter_banner(&self, app: &AppWindow) {
        let lang = self.resolved_lang;
        match self.adapter_status {
            AdapterStatus::Ready => {
                app.set_adapter_banner_visible(false);
            }
            AdapterStatus::PoweredOff => {
                app.set_adapter_banner_visible(true);
                app.set_adapter_banner_title(tr(lang, "adapter.offTitle").into());
                app.set_adapter_banner_message(tr(lang, "adapter.offMessage").into());
            }
            AdapterStatus::Unavailable => {
                app.set_adapter_banner_visible(true);
                app.set_adapter_banner_title(tr(lang, "adapter.unavailableTitle").into());
                app.set_adapter_banner_message(tr(lang, "adapter.unavailableMessage").into());
            }
        }
    }

    fn refresh_reconnect_banner_copy(&self, app: &AppWindow) {
        if !self.last_disconnected_name.is_empty() {
            let lang = self.resolved_lang;
            let body = format!(
                "{}{}{}",
                tr(lang, "reconnect.bodyPrefix"),
                self.last_disconnected_name,
                tr(lang, "reconnect.bodySuffix")
            );
            app.set_reconnect_banner_body(body.into());
        }
    }

    fn refresh_ble_ui(&self, app: &AppWindow) {
        let lang = self.resolved_lang;
        let snap = &self.ble_snapshot;

        if snap.is_connecting {
            app.set_ble_state(1);
            app.set_ble_status_text(tr(lang, "header.status.connecting").into());
            app.set_ble_status_meta(tr(lang, "header.meta.connecting").into());
        } else if snap.is_connected {
            app.set_ble_state(2);
            app.set_ble_status_text(tr(lang, "header.status.connected").into());
            let proto = if snap.is_unsupported_device {
                tr(lang, "ble.unsupportedController")
            } else {
                snap.active_profile.short_label()
            };
            let name = if snap.device_name.is_empty() {
                tr(lang, "ble.unknownDevice")
            } else {
                &snap.device_name
            };
            app.set_ble_status_meta(format!("{name} · {proto}").into());
        } else {
            app.set_ble_state(0);
            app.set_ble_status_text(tr(lang, "header.status.disconnected").into());
            app.set_ble_status_meta(tr(lang, "header.meta.disconnected").into());
        }

        let connect_disabled =
            snap.is_connecting || self.adapter_status != AdapterStatus::Ready;
        app.set_ble_connect_disabled(connect_disabled);
        app.set_ble_is_connected(snap.is_connected);
        app.set_unsupported_banner_visible(snap.is_unsupported_device);
        if snap.is_connected {
            app.set_reconnect_banner_visible(false);
        }
    }

    fn refresh_static_ui(&self, app: &AppWindow, sync_wheel: bool) {
        let rgb = self.config.rgb;
        let hex = rgb_to_hex(rgb);

        app.set_power_on(self.power);
        app.set_static_color(to_slint_color(rgb));
        app.set_hex_text(hex.clone().into());
        app.set_rgb_readout(format!("R {}  ·  G {}  ·  B {}", rgb.r, rgb.g, rgb.b).into());
        app.set_brightness(self.config.brightness as i32);

        if sync_wheel {
            let hsv = rgb_to_hsv(rgb);
            if hsv.s > 0.005 {
                app.set_wheel_hue(hsv.h);
            }
            app.set_wheel_sat(hsv.s);
        }

        if !self.effect_mode || !self.power {
            self.apply_ambient_output(app, rgb, self.config.brightness, self.power);
            let label = if !self.power {
                tr(self.resolved_lang, "strip.off").to_string()
            } else {
                tr_fmt(
                    self.resolved_lang,
                    "strip.static",
                    &[
                        ("hex", &hex),
                        ("brightness", &self.config.brightness.to_string()),
                    ],
                )
            };
            app.set_strip_mode_label(label.into());
        }
    }

    fn refresh_presets_ui(&self, app: &AppWindow) {
        let current_rgb = self.config.rgb;
        let items: Vec<PresetItem> = self
            .config
            .presets
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let p_rgb = p.rgb();
                let hex = rgb_to_hex(p_rgb);
                let active = !self.preset_edit_mode && p_rgb == current_rgb;
                PresetItem {
                    index: i as i32,
                    name: preset_display_name(self.resolved_lang, &p.id, &p.name).into(),
                    hex: hex.into(),
                    color: to_slint_color(p_rgb),
                    active,
                }
            })
            .collect();

        if self.presets_model.row_count() != items.len() {
            self.presets_model.set_vec(items);
        } else {
            for (i, item) in items.into_iter().enumerate() {
                if self.presets_model.row_data(i).as_ref() != Some(&item) {
                    self.presets_model.set_row_data(i, item);
                }
            }
        }
        app.set_preset_edit_mode(self.preset_edit_mode);
    }

    /// Lightweight zero-allocation active-state sync used during Color Wheel drags.
    fn sync_presets_active_only(&self) {
        let current_rgb = self.config.rgb;
        let row_count = self.presets_model.row_count();
        for (i, p) in self.config.presets.iter().enumerate() {
            if i >= row_count {
                break;
            }
            let should_be_active = !self.preset_edit_mode && p.rgb() == current_rgb;
            if let Some(mut row) = self.presets_model.row_data(i)
                && row.active != should_be_active
            {
                row.active = should_be_active;
                self.presets_model.set_row_data(i, row);
            }
        }
    }

    fn refresh_effects_ui(&self, app: &AppWindow, sync_hex_inputs: bool) {
        let c1 = self.config.effect_color1;
        let c2 = self.config.effect_color2;
        let hex1 = rgb_to_hex(c1.rgb());
        let hex2 = rgb_to_hex(c2.rgb());
        let is_running = self.effect_mode && self.power;

        app.set_effect_running(is_running);
        app.set_effect_color1(to_slint_color(c1.rgb()));
        app.set_effect_color2(to_slint_color(c2.rgb()));
        app.set_effect_color1_brightness(c1.brightness as i32);
        app.set_effect_color2_brightness(c2.brightness as i32);

        if sync_hex_inputs {
            app.set_effect_color1_hex(hex1.clone().into());
            app.set_effect_color2_hex(hex2.clone().into());
        }

        let t1 = scale_rgb_by_brightness(c1.rgb(), c1.brightness.max(15));
        let t2 = scale_rgb_by_brightness(c2.rgb(), c2.brightness.max(15));
        app.set_effect_track_color1(to_slint_color(t1));
        app.set_effect_track_color2(to_slint_color(t2));

        let cycle_sec = format!("{:.1}", get_cycle_duration_ms(self.config.speed) as f64 / 1000.0);
        let speed_str = self.config.speed.to_string();
        app.set_speed(self.config.speed as i32);
        app.set_speed_label(
            tr_fmt(
                self.resolved_lang,
                "effects.speedValue",
                &[("speed", &speed_str), ("sec", &cycle_sec)],
            )
            .into(),
        );

        if !is_running {
            let dir_key = if self.effect_mode && !self.power {
                "effects.pausedOff"
            } else {
                "effects.stopped"
            };
            app.set_effect_direction_label(tr(self.resolved_lang, dir_key).into());
            app.set_effect_live_readout(
                format!(
                    "{hex1} ({}%) ⇄ {hex2} ({}%)",
                    c1.brightness, c2.brightness
                )
                .into(),
            );
        }
    }

    fn refresh_favorites_ui(&self, app: &AppWindow) {
        let items: Vec<FavoriteEffectItem> = self
            .config
            .favorite_effects
            .iter()
            .map(|fx| {
                let hex1 = rgb_to_hex(fx.color1.rgb());
                let hex2 = rgb_to_hex(fx.color2.rgb());
                let s1 = scale_rgb_by_brightness(fx.color1.rgb(), fx.color1.brightness.max(15));
                let s2 = scale_rgb_by_brightness(fx.color2.rgb(), fx.color2.brightness.max(15));
                FavoriteEffectItem {
                    id: fx.id.clone().into(),
                    name: fx.name.clone().into(),
                    spec: format!(
                        "{hex1} ({}%) ⇄ {hex2} ({}%) · {}%",
                        fx.color1.brightness, fx.color2.brightness, fx.speed
                    )
                    .into(),
                    color1: to_slint_color(s1),
                    color2: to_slint_color(s2),
                    selected: self.selected_favorite_id.as_deref() == Some(fx.id.as_str()),
                }
            })
            .collect();
        app.set_favorites(ModelRc::new(VecModel::from(items)));
    }

    fn refresh_channel_order_ui(&self, app: &AppWindow) {
        app.set_channel_order(self.config.channel_order.as_str().into());
    }

    fn refresh_ble_picker_ui(&self, app: &AppWindow) {
        let lang = self.resolved_lang;
        app.set_ble_picker_filter_all(self.ble_picker_filter_all);

        let subtitle = if let Some(target) = self.ble_picker_connecting_target.as_deref() {
            tr_fmt(lang, "blePicker.connectingTo", &[("name", target)])
        } else {
            tr(lang, "blePicker.subtitle").to_string()
        };
        app.set_ble_picker_subtitle(subtitle.into());

        let unnamed = tr(lang, "blePicker.unnamed");
        let visible: Vec<&DiscoveredDevice> = if self.ble_picker_filter_all {
            self.discovered_devices.iter().collect()
        } else {
            self.discovered_devices.iter().filter(|d| d.is_led).collect()
        };

        let items: Vec<BleDeviceItem> = visible
            .iter()
            .map(|d| {
                let name = if d.name.trim().is_empty() {
                    unnamed.to_string()
                } else {
                    d.name.trim().to_string()
                };
                let addr_line = match d.rssi {
                    Some(rssi) => format!("{}  ·  {rssi} dBm", d.address),
                    None => d.address.clone(),
                };
                BleDeviceItem {
                    id: d.id.clone().into(),
                    name: name.into(),
                    address: addr_line.into(),
                    is_led: d.is_led,
                }
            })
            .collect();

        if items.is_empty() {
            let hidden_count = if !self.ble_picker_filter_all {
                self.discovered_devices.len()
            } else {
                0
            };
            let hint = if hidden_count > 0 {
                let c = hidden_count.to_string();
                tr_fmt(lang, "blePicker.emptyHidden", &[("count", &c)])
            } else {
                tr(lang, "blePicker.emptyScanning").to_string()
            };
            app.set_ble_picker_empty_hint(hint.into());
        } else {
            app.set_ble_picker_empty_hint(SharedString::new());
        }

        app.set_ble_devices(ModelRc::new(VecModel::from(items)));
    }

    fn start_dual_effect(&mut self, app: &AppWindow, reset_phase: bool) {
        let was_off = !self.power;
        self.effect_mode = true;
        self.power = true;
        if was_off {
            self.send_power(true);
        }
        self.prepare_ble_for_dual_effect();
        self.sync_effect_shared(reset_phase, true);
        self.refresh_static_ui(app, false);
        self.refresh_effects_ui(app, false);
    }

    fn stop_dual_effect(&mut self, app: &AppWindow, restore_static: bool) {
        let was_running = self.effect_mode;
        self.effect_mode = false;
        self.sync_effect_shared(false, true);
        self.refresh_static_ui(app, false);
        self.refresh_effects_ui(app, false);

        if was_running && restore_static && self.power && self.ble_snapshot.is_connected {
            if self.ble_snapshot.active_profile == ProtocolProfile::ElkBledom {
                self.send_current_brightness(false);
            }
            self.send_current_color(false);
        }
    }

    fn start_sleep_timer(&mut self, app: &AppWindow, mins_raw: i64) {
        if !(1..=720).contains(&mins_raw) {
            let msg = tr(self.resolved_lang, "toast.timerInvalid").to_string();
            self.show_toast(app, msg, ToastKind::Warn, 3400);
            return;
        }
        let secs = (mins_raw as u64) * 60;
        let deadline = Instant::now() + Duration::from_secs(secs);
        if let Ok(mut guard) = self.timer_shared.lock() {
            guard.deadline = Some(deadline);
        }
        self.timer_notify.notify_one();

        app.set_timer_active(true);
        app.set_timer_countdown(format_countdown(secs).into());
        let mins_str = mins_raw.to_string();
        let msg = tr_fmt(
            self.resolved_lang,
            "toast.timerStarted",
            &[("mins", &mins_str)],
        );
        self.show_toast(app, msg, ToastKind::Success, 3400);
    }

    fn cancel_sleep_timer(&mut self, app: &AppWindow, silent: bool) {
        if let Ok(mut guard) = self.timer_shared.lock() {
            guard.deadline = None;
        }
        self.timer_notify.notify_one();
        app.set_timer_active(false);
        app.set_timer_countdown("00:00".into());

        if !silent {
            let msg = tr(self.resolved_lang, "toast.timerCancelled").to_string();
            self.show_toast(app, msg, ToastKind::Info, 3000);
        }
    }

    fn clear_all_config(&mut self, app: &AppWindow) {
        if self.effect_mode {
            self.stop_dual_effect(app, false);
        }
        self.cancel_sleep_timer(app, true);

        app.set_fav_form_open(false);
        app.set_fav_name_draft(SharedString::new());

        self.config = AppConfig::default();
        self.selected_favorite_id = None;
        self.preset_edit_mode = false;
        self.config_cleared = true;

        if let Some(path) = self.config_path.as_ref() {
            let _ = AppConfig::clear_at_path(path);
        }

        let _ = self
            .ble_cmd_tx
            .send(BleCommand::SetAutoReconnect(self.config.auto_reconnect));
        self.sync_effect_shared(true, true);

        app.set_clear_confirm_open(false);
        self.apply_theme(app);
        self.apply_language(app);
        self.refresh_channel_order_ui(app);
        let msg = tr(self.resolved_lang, "toast.configCleared").to_string();
        self.show_toast(app, msg, ToastKind::Success, 3400);
    }
}

/// Runs the native RGB BLEDOM application UI and background BLE/effects/timer runtime.
pub fn run_app() -> Result<(), slint::PlatformError> {
    let config_path = AppConfig::default_config_path();
    let config = config_path
        .as_deref()
        .map(AppConfig::load_from_path)
        .unwrap_or_default();

    let os_theme = platform::detect_os_theme();
    let resolved_lang = resolve_language(config.language);

    let app = AppWindow::new()?;
    app.set_wheel_image(create_cached_wheel_image());

    // Restore validated window size & visible screen position
    let work_areas = platform::get_work_areas();
    let initial_bounds = resolve_initial_window_bounds(config.window.as_ref(), &work_areas);
    app.window().set_size(LogicalSize::new(
        initial_bounds.width as f32,
        initial_bounds.height as f32,
    ));
    if let (Some(x), Some(y)) = (initial_bounds.x, initial_bounds.y) {
        app.window().set_position(PhysicalPosition::new(x, y));
    }
    if initial_bounds.maximized {
        app.window().set_maximized(true);
    }

    // Spawn lightweight Tokio background runtime (2 worker threads for minimal RAM)
    let (ble_cmd_tx, ble_cmd_rx) = mpsc::unbounded_channel::<BleCommand>();
    let (ble_event_tx, mut ble_event_rx) = mpsc::unbounded_channel::<BleEvent>();

    let effect_shared = Arc::new(Mutex::new(EffectShared {
        running: false,
        color1: config.effect_color1,
        color2: config.effect_color2,
        speed: config.speed,
        channel_order: config.channel_order,
        ble_connected: false,
        ble_profile: ProtocolProfile::Triones,
        phase: 0.0,
        last_ble_key: String::new(),
    }));
    let effect_notify = Arc::new(Notify::new());

    let timer_shared = Arc::new(Mutex::new(SleepTimerShared { deadline: None }));
    let timer_notify = Arc::new(Notify::new());

    let initial_auto_reconnect = config.auto_reconnect;
    let presets_model = Rc::new(VecModel::default());
    app.set_presets(ModelRc::from(presets_model.clone()));

    let state = Rc::new(RefCell::new(AppState {
        config_path,
        config,
        config_cleared: false,
        power: true,
        effect_mode: false,
        preset_edit_mode: false,
        selected_favorite_id: None,
        os_theme,
        resolved_theme: os_theme,
        resolved_lang,
        ble_snapshot: BleSnapshot::default(),
        adapter_status: AdapterStatus::Ready,
        ble_picker_open: false,
        ble_picker_filter_all: false,
        ble_picker_connecting_target: None,
        discovered_devices: Vec::new(),
        last_disconnected_name: String::new(),
        slot_picker_target: None,
        slot_picker_rgb: Rgb::new(255, 106, 0),
        next_toast_id: 1,
        toasts: Rc::new(VecModel::default()),
        presets_model,
        ble_cmd_tx: ble_cmd_tx.clone(),
        effect_shared: effect_shared.clone(),
        effect_notify: effect_notify.clone(),
        timer_shared: timer_shared.clone(),
        timer_notify: timer_notify.clone(),
    }));

    // Initial UI hydration
    {
        let mut st = state.borrow_mut();
        st.apply_theme(&app);
        st.apply_language(&app);
        st.refresh_channel_order_ui(&app);
    }

    // Pending BLE event buffer drained safely on the Slint UI thread
    let pending_ble_events: Arc<Mutex<Vec<BleEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let ui_ble_drain_scheduled = Arc::new(AtomicBool::new(false));
    let ui_effect_frame_pending = Arc::new(AtomicBool::new(false));
    type EffectFrameSample = (f64, Rgb, u8, bool);
    let ui_effect_latest: Arc<Mutex<Option<EffectFrameSample>>> = Arc::new(Mutex::new(None));

    // Shared UI-thread handle to drain BLE events
    let app_weak_for_ble = app.as_weak();
    let state_weak_ble = Rc::downgrade(&state);
    let pending_ble_for_ui = pending_ble_events.clone();
    let drain_flag_for_ui = ui_ble_drain_scheduled.clone();

    let ble_drain_trigger = move || {
        let app_weak = app_weak_for_ble.clone();
        let pending = pending_ble_for_ui.clone();
        let flag = drain_flag_for_ui.clone();
        let _ = slint::invoke_from_event_loop(move || {
            flag.store(false, Ordering::SeqCst);
            let events: Vec<BleEvent> = pending
                .lock()
                .map(|mut g| g.drain(..).collect())
                .unwrap_or_default();
            if events.is_empty() {
                return;
            }
            // Note: we pass events through a thread-local dispatcher set below
            BLE_EVENT_DISPATCH.with(|cell| {
                if let Some(dispatch) = cell.borrow().as_ref() {
                    dispatch(&app_weak, events);
                }
            });
        });
    };

    // Register UI-thread BLE event dispatcher
    {
        let st_rc = state.clone();
        BLE_EVENT_DISPATCH.with(|cell| {
            *cell.borrow_mut() = Some(Box::new(move |app_weak: &Weak<AppWindow>, events: Vec<BleEvent>| {
                let Some(app) = app_weak.upgrade() else {
                    return;
                };
                let mut st = st_rc.borrow_mut();
                for ev in events {
                    handle_ble_event(&mut st, &app, ev);
                }
            }));
        });
    }

    // Register UI-thread effect frame applier
    {
        let st_rc = state.clone();
        let latest_ref = ui_effect_latest.clone();
        let flag_ref = ui_effect_frame_pending.clone();
        EFFECT_FRAME_DISPATCH.with(|cell| {
            *cell.borrow_mut() = Some(Box::new(move |app_weak: &Weak<AppWindow>| {
                flag_ref.store(false, Ordering::SeqCst);
                let sample = latest_ref.lock().ok().and_then(|mut g| g.take());
                let Some((u, rgb, brightness, forward)) = sample else {
                    return;
                };
                let Some(app) = app_weak.upgrade() else {
                    return;
                };
                let st = st_rc.borrow();
                if !st.effect_mode || !st.power {
                    return;
                }
                let live_hex = rgb_to_hex(rgb);
                let hex1 = rgb_to_hex(st.config.effect_color1.rgb());
                let hex2 = rgb_to_hex(st.config.effect_color2.rgb());
                let b1 = st.config.effect_color1.brightness.to_string();
                let b2 = st.config.effect_color2.brightness.to_string();
                let live_b = brightness.to_string();

                st.apply_ambient_output(&app, rgb, brightness, true);
                app.set_effect_playhead_u(u as f32);
                app.set_effect_playhead_color(to_slint_color(rgb));
                app.set_effect_direction_label(
                    tr(
                        st.resolved_lang,
                        if forward {
                            "effects.dir1to2"
                        } else {
                            "effects.dir2to1"
                        },
                    )
                    .into(),
                );
                app.set_effect_live_readout(
                    tr_fmt(
                        st.resolved_lang,
                        "effects.liveReadout",
                        &[("hex", &live_hex), ("brightness", &live_b)],
                    )
                    .into(),
                );
                app.set_strip_mode_label(
                    tr_fmt(
                        st.resolved_lang,
                        "strip.loop",
                        &[
                            ("hex1", &hex1),
                            ("b1", &b1),
                            ("hex2", &hex2),
                            ("b2", &b2),
                            ("liveHex", &live_hex),
                            ("liveBrightness", &live_b),
                        ],
                    )
                    .into(),
                );
            }));
        });
    }

    // Register UI-thread sleep timer dispatcher
    {
        let st_rc = state.clone();
        TIMER_TICK_DISPATCH.with(|cell| {
            *cell.borrow_mut() = Some(Box::new(move |app_weak: &Weak<AppWindow>, remaining: Option<u64>, expired: bool| {
                let Some(app) = app_weak.upgrade() else {
                    return;
                };
                let mut st = st_rc.borrow_mut();
                if expired {
                    st.cancel_sleep_timer(&app, true);
                    st.power = false;
                    st.sync_effect_shared(false, true);
                    st.send_power(false);
                    st.refresh_static_ui(&app, false);
                    st.refresh_effects_ui(&app, false);
                    let msg = tr(st.resolved_lang, "toast.timerExpired").to_string();
                    st.show_toast(&app, msg, ToastKind::Info, 5000);
                } else if let Some(secs) = remaining {
                    app.set_timer_active(true);
                    app.set_timer_countdown(format_countdown(secs).into());
                }
            }));
        });
    }

    // Keep state_weak_ble alive reference check clean
    let _ = state_weak_ble;

    // Spawn dedicated background Tokio runtime thread
    let bg_ble_cmd_tx = ble_cmd_tx.clone();
    let bg_effect_shared = effect_shared.clone();
    let bg_effect_notify = effect_notify.clone();
    let bg_timer_shared = timer_shared.clone();
    let bg_timer_notify = timer_notify.clone();
    let bg_pending_ble = pending_ble_events.clone();
    let bg_drain_flag = ui_ble_drain_scheduled.clone();
    let bg_effect_latest = ui_effect_latest.clone();
    let bg_effect_flag = ui_effect_frame_pending.clone();
    let app_weak_effect = app.as_weak();
    let app_weak_timer = app.as_weak();

    std::thread::Builder::new()
        .name("rgb-bledom-bg".into())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("Failed to initialize Tokio runtime");

            rt.block_on(async move {
                // 1. BLE Event forwarder to Slint UI thread
                let forward_task = tokio::spawn(async move {
                    while let Some(ev) = ble_event_rx.recv().await {
                        if let Ok(mut buf) = bg_pending_ble.lock() {
                            buf.push(ev);
                        }
                        if !bg_drain_flag.swap(true, Ordering::SeqCst) {
                            ble_drain_trigger();
                        }
                    }
                });

                // 2. Minimized-safe Two-Color Ping-Pong Effect task (~12.5 FPS BLE, ~30 FPS UI)
                let effect_ble_tx = bg_ble_cmd_tx.clone();
                let effect_task = tokio::spawn(async move {
                    let mut last_tick: Option<Instant> = None;
                    let mut last_ble_sent: Option<Instant> = None;

                    loop {
                        let is_running = bg_effect_shared
                            .lock()
                            .map(|g| g.running)
                            .unwrap_or(false);
                        if !is_running {
                            last_tick = None;
                            last_ble_sent = None;
                            bg_effect_notify.notified().await;
                            continue;
                        }

                        tokio::time::sleep(Duration::from_millis(33)).await;

                        let now = Instant::now();
                        let dt_ms = last_tick
                            .map(|prev| now.saturating_duration_since(prev).as_secs_f64() * 1000.0)
                            .unwrap_or(33.0)
                            .clamp(0.0, 250.0);
                        last_tick = Some(now);

                        let (sample, ble_packet) = {
                            let Ok(mut shared) = bg_effect_shared.lock() else {
                                continue;
                            };
                            if !shared.running {
                                continue;
                            }
                            let cycle_ms = get_cycle_duration_ms(shared.speed) as f64;
                            shared.phase = (shared.phase + dt_ms / cycle_ms) % 1.0;
                            let sample = sample_dual_transition(
                                shared.color1,
                                shared.color2,
                                shared.phase,
                            );

                            let due_for_ble = last_ble_sent
                                .map(|ts| {
                                    now.saturating_duration_since(ts)
                                        >= Duration::from_millis(EFFECT_BLE_INTERVAL_MS)
                                })
                                .unwrap_or(true);

                            let mut pkt = None;
                            if shared.ble_connected && due_for_ble {
                                let scaled =
                                    scale_rgb_by_brightness(sample.rgb, sample.brightness);
                                let key = format!(
                                    "{},{},{},{},{:?}",
                                    scaled.r,
                                    scaled.g,
                                    scaled.b,
                                    shared.channel_order.as_str(),
                                    shared.ble_profile
                                );
                                if key != shared.last_ble_key {
                                    shared.last_ble_key = key;
                                    last_ble_sent = Some(now);
                                    pkt = Some(build_scaled_color_packet(
                                        shared.ble_profile,
                                        sample.rgb,
                                        sample.brightness,
                                        shared.channel_order,
                                    ));
                                }
                            }
                            (sample, pkt)
                        };

                        // BLE transmission happens right on Tokio thread — works even when minimized!
                        if let Some(bytes) = ble_packet {
                            let _ = effect_ble_tx.send(BleCommand::SendThrottled { bytes });
                        }

                        // Coalesced UI visual frame update
                        if let Ok(mut slot) = bg_effect_latest.lock() {
                            *slot = Some((
                                sample.u,
                                sample.rgb,
                                sample.brightness,
                                sample.forward,
                            ));
                        }
                        if !bg_effect_flag.swap(true, Ordering::SeqCst) {
                            let weak = app_weak_effect.clone();
                            let _ = slint::invoke_from_event_loop(move || {
                                EFFECT_FRAME_DISPATCH.with(|cell| {
                                    if let Some(dispatch) = cell.borrow().as_ref() {
                                        dispatch(&weak);
                                    }
                                });
                            });
                        }
                    }
                });

                // 3. Background Sleep Timer task (fires accurately even when minimized)
                let timer_task = tokio::spawn(async move {
                    loop {
                        let deadline = bg_timer_shared.lock().ok().and_then(|g| g.deadline);
                        let Some(target) = deadline else {
                            bg_timer_notify.notified().await;
                            continue;
                        };

                        let now = Instant::now();
                        if now >= target {
                            if let Ok(mut g) = bg_timer_shared.lock() {
                                g.deadline = None;
                            }
                            let weak = app_weak_timer.clone();
                            let _ = slint::invoke_from_event_loop(move || {
                                TIMER_TICK_DISPATCH.with(|cell| {
                                    if let Some(dispatch) = cell.borrow().as_ref() {
                                        dispatch(&weak, None, true);
                                    }
                                });
                            });
                            continue;
                        }

                        let remaining_secs =
                            target.saturating_duration_since(now).as_secs_f64().ceil() as u64;
                        let weak = app_weak_timer.clone();
                        let _ = slint::invoke_from_event_loop(move || {
                            TIMER_TICK_DISPATCH.with(|cell| {
                                if let Some(dispatch) = cell.borrow().as_ref() {
                                    dispatch(&weak, Some(remaining_secs), false);
                                }
                            });
                        });

                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                            _ = bg_timer_notify.notified() => {}
                        }
                    }
                });

                // 4. BLE Manager worker (exits cleanly on BleCommand::Shutdown)
                run_ble_worker(ble_cmd_rx, ble_event_tx, initial_auto_reconnect).await;

                forward_task.abort();
                effect_task.abort();
                timer_task.abort();
            });
        })
        .expect("Failed to spawn background runtime thread");

    // Wire all UI callbacks
    wire_callbacks(&app, &state);

    // Register HWND for single-instance activation & apply initial Windows DWM theme once created
    {
        let weak = app.as_weak();
        let st = state.clone();
        Timer::single_shot(Duration::from_millis(40), move || {
            if let Some(app) = weak.upgrade() {
                platform::register_main_window(app.window());
                let resolved = st.borrow().resolved_theme;
                platform::apply_window_theme(app.window(), resolved);
            }
        });
    }

    // Persist window geometry on close unless user explicitly cleared config
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.window().on_close_requested(move || {
            let mut s = st.borrow_mut();
            if !s.config_cleared
                && let Some(app) = weak.upgrade()
            {
                let win = app.window();
                let scale = win.scale_factor().max(0.5);
                let pos = win.position();
                let size = win.size();
                let maximized = win.is_maximized();

                // Only overwrite x/y/w/h when not maximized (preserve normal bounds if previously saved)
                if !maximized {
                    s.config.window = Some(WindowBounds {
                        x: pos.x,
                        y: pos.y,
                        width: (size.width as f32 / scale).round().max(1.0) as u32,
                        height: (size.height as f32 / scale).round().max(1.0) as u32,
                        maximized: false,
                    });
                } else if let Some(ref mut prev) = s.config.window {
                    prev.maximized = true;
                } else {
                    s.config.window = Some(WindowBounds {
                        x: 100,
                        y: 100,
                        width: crate::config::DEFAULT_WINDOW_WIDTH,
                        height: crate::config::DEFAULT_WINDOW_HEIGHT,
                        maximized: true,
                    });
                }
                if let Some(path) = s.config_path.as_ref() {
                    let _ = s.config.save_to_path(path);
                }
            }
            let _ = s.ble_cmd_tx.send(BleCommand::Shutdown);
            CloseRequestResponse::HideWindow
        });
    }

    app.run()
}

type BleDispatchFn = Box<dyn Fn(&Weak<AppWindow>, Vec<BleEvent>)>;
type EffectDispatchFn = Box<dyn Fn(&Weak<AppWindow>)>;
type TimerDispatchFn = Box<dyn Fn(&Weak<AppWindow>, Option<u64>, bool)>;

thread_local! {
    static BLE_EVENT_DISPATCH: RefCell<Option<BleDispatchFn>> = const { RefCell::new(None) };
    static EFFECT_FRAME_DISPATCH: RefCell<Option<EffectDispatchFn>> = const { RefCell::new(None) };
    static TIMER_TICK_DISPATCH: RefCell<Option<TimerDispatchFn>> = const { RefCell::new(None) };
}

fn handle_ble_event(st: &mut AppState, app: &AppWindow, ev: BleEvent) {
    match ev {
        BleEvent::AdapterStatusChanged(status) => {
            st.adapter_status = status;
            st.refresh_adapter_banner(app);
            st.refresh_ble_ui(app);
        }
        BleEvent::DevicesUpdated(devices) => {
            st.discovered_devices = devices;
            if st.ble_picker_open {
                st.refresh_ble_picker_ui(app);
            }
        }
        BleEvent::StateChanged(snap) => {
            st.ble_snapshot = snap;
            st.sync_effect_shared(false, false);
            st.refresh_ble_ui(app);
        }
        BleEvent::Connected(snap) => {
            st.ble_snapshot = snap.clone();
            st.ble_picker_open = false;
            st.ble_picker_connecting_target = None;
            app.set_ble_picker_open(false);

            if st.effect_mode && st.power {
                st.prepare_ble_for_dual_effect();
            }
            st.sync_effect_shared(false, true);
            st.refresh_ble_ui(app);

            let name = if snap.device_name.is_empty() {
                tr(st.resolved_lang, "ble.unknownDevice")
            } else {
                &snap.device_name
            };
            let (msg, kind) = if snap.is_unsupported_device {
                (
                    tr_fmt(
                        st.resolved_lang,
                        "toast.connectedUnsupported",
                        &[("name", name)],
                    ),
                    ToastKind::Warn,
                )
            } else {
                (
                    tr_fmt(
                        st.resolved_lang,
                        "toast.connected",
                        &[("name", name), ("profile", snap.active_profile.short_label())],
                    ),
                    ToastKind::Success,
                )
            };
            st.show_toast(app, msg, kind, 3400);
        }
        BleEvent::Disconnected {
            unexpected,
            device_name,
            can_reconnect,
        } => {
            let display = if device_name.is_empty() {
                tr(st.resolved_lang, "ble.unknownDevice").to_string()
            } else {
                device_name
            };
            if unexpected && can_reconnect {
                st.last_disconnected_name = display.clone();
                st.refresh_reconnect_banner_copy(app);
                app.set_reconnect_banner_visible(true);
                let msg = tr_fmt(
                    st.resolved_lang,
                    "toast.disconnectedUnexpected",
                    &[("name", &display)],
                );
                st.show_toast(app, msg, ToastKind::Warn, 4500);
            } else if !unexpected {
                let msg = tr_fmt(
                    st.resolved_lang,
                    "toast.disconnected",
                    &[("name", &display)],
                );
                st.show_toast(app, msg, ToastKind::Info, 3000);
            }
        }
        BleEvent::ConnectError(err) => {
            st.ble_picker_connecting_target = None;
            if st.ble_picker_open {
                st.ble_picker_open = false;
                app.set_ble_picker_open(false);
            }
            let msg = if err.trim().is_empty() {
                tr(st.resolved_lang, "ble.errConnectFailed").to_string()
            } else {
                err
            };
            st.show_toast(app, msg, ToastKind::Error, 4000);
        }
        BleEvent::ReconnectError(err) => {
            let msg = tr_fmt(st.resolved_lang, "toast.reconnectFailed", &[("err", &err)]);
            st.show_toast(app, msg, ToastKind::Error, 4000);
        }
    }
}

fn wire_callbacks(app: &AppWindow, state: &Rc<RefCell<AppState>>) {
    // OS theme live update
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_system_theme_changed(move |is_light| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.os_theme = if is_light {
                ResolvedTheme::Light
            } else {
                ResolvedTheme::Dark
            };
            if s.config.theme == ThemeMode::System {
                s.apply_theme(&app);
            }
        });
    }

    // Header Connect Quick / All BLE / Disconnect / Adapter Retry / Quick Reconnect
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_connect_quick_clicked(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.ble_picker_open = true;
            s.ble_picker_filter_all = false;
            s.ble_picker_connecting_target = None;
            s.discovered_devices.clear();
            s.refresh_ble_picker_ui(&app);
            app.set_ble_picker_open(true);
            let _ = s.ble_cmd_tx.send(BleCommand::StartScan);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_connect_all_clicked(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.ble_picker_open = true;
            s.ble_picker_filter_all = true;
            s.ble_picker_connecting_target = None;
            s.discovered_devices.clear();
            s.refresh_ble_picker_ui(&app);
            app.set_ble_picker_open(true);
            let _ = s.ble_cmd_tx.send(BleCommand::StartScan);
        });
    }
    {
        let st = state.clone();
        app.on_disconnect_clicked(move || {
            let _ = st.borrow().ble_cmd_tx.send(BleCommand::Disconnect);
        });
    }
    {
        let st = state.clone();
        app.on_adapter_retry_clicked(move || {
            let _ = st.borrow().ble_cmd_tx.send(BleCommand::CheckAdapter);
        });
    }
    {
        let st = state.clone();
        app.on_quick_reconnect_clicked(move || {
            let _ = st.borrow().ble_cmd_tx.send(BleCommand::Reconnect);
        });
    }
    {
        let weak = app.as_weak();
        app.on_dismiss_reconnect_clicked(move || {
            if let Some(app) = weak.upgrade() {
                app.set_reconnect_banner_visible(false);
            }
        });
    }

    // BLE Picker modal events
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_ble_picker_closed(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.ble_picker_open = false;
            s.ble_picker_connecting_target = None;
            app.set_ble_picker_open(false);
            let _ = s.ble_cmd_tx.send(BleCommand::StopScan);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_ble_picker_filter_changed(move |all| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.ble_picker_filter_all = all;
            s.refresh_ble_picker_ui(&app);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_ble_device_selected(move |dev_id| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let id = dev_id.to_string();
            let label = s
                .discovered_devices
                .iter()
                .find(|d| d.id == id)
                .map(|d| {
                    if d.name.trim().is_empty() {
                        d.address.clone()
                    } else {
                        d.name.trim().to_string()
                    }
                })
                .unwrap_or_else(|| id.clone());
            s.ble_picker_connecting_target = Some(label);
            s.refresh_ble_picker_ui(&app);
            let _ = s.ble_cmd_tx.send(BleCommand::ConnectDevice(id));
        });
    }

    // Power button
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_power_toggled(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.power = !s.power;
            s.send_power(s.power);
            if s.power && s.effect_mode {
                s.prepare_ble_for_dual_effect();
            }
            s.sync_effect_shared(false, true);
            s.refresh_static_ui(&app, false);
            s.refresh_effects_ui(&app, false);
        });
    }

    // Color wheel drag / click
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_wheel_pointer(move |x, y, size, is_final| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let (hue, sat) = wheel_coords_to_hsv(x, y, size, 16.0);
            let rgb = hsv_to_rgb(hue, sat, 1.0);
            let prev_rgb = s.config.rgb;
            let was_effect = s.effect_mode;
            let was_power = s.power;

            // Always move thumb immediately at full display refresh rate
            app.set_wheel_hue(hue);
            app.set_wheel_sat(sat);

            if rgb != prev_rgb || was_effect || !was_power {
                s.config.rgb = rgb;

                if was_effect {
                    s.stop_dual_effect(&app, false);
                }
                if !s.power {
                    s.power = true;
                    s.send_power(true);
                }
                if was_effect
                    && s.ble_snapshot.is_connected
                    && s.ble_snapshot.active_profile == ProtocolProfile::ElkBledom
                {
                    s.send_current_brightness(false);
                }

                s.refresh_static_ui(&app, false);
                s.sync_presets_active_only();
                s.send_current_color(true);
            }
            if is_final {
                s.save_config();
            }
        });
    }

    // Main HEX input commit
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_hex_committed(move |raw| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let current_hex = rgb_to_hex(s.config.rgb);
            if raw.trim().eq_ignore_ascii_case(&current_hex) {
                app.set_hex_text(current_hex.into());
                return;
            }
            let Some(parsed) = hex_to_rgb(&raw) else {
                app.set_hex_text(current_hex.into());
                let msg = tr_fmt(
                    s.resolved_lang,
                    "toast.invalidHex",
                    &[("example", "#FF7A00")],
                );
                s.show_toast(&app, msg, ToastKind::Warn, 3000);
                return;
            };

            s.config.rgb = parsed;
            if s.effect_mode {
                s.stop_dual_effect(&app, false);
            }
            if !s.power {
                s.power = true;
                s.send_power(true);
            }
            s.refresh_static_ui(&app, true);
            s.refresh_presets_ui(&app);
            s.save_config();
            if s.ble_snapshot.is_connected
                && s.ble_snapshot.active_profile == ProtocolProfile::ElkBledom
            {
                s.send_current_brightness(false);
            }
            s.send_current_color(false);
        });
    }

    // Copy HEX to clipboard
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_copy_hex_clicked(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let hex = rgb_to_hex(s.config.rgb);
            let copied = arboard::Clipboard::new()
                .and_then(|mut cb| cb.set_text(hex.clone()))
                .is_ok();
            let (msg, kind) = if copied {
                (
                    tr_fmt(s.resolved_lang, "toast.hexCopied", &[("hex", &hex)]),
                    ToastKind::Success,
                )
            } else {
                (
                    tr_fmt(s.resolved_lang, "toast.hexCurrent", &[("hex", &hex)]),
                    ToastKind::Info,
                )
            };
            s.show_toast(&app, msg, kind, 2000);
        });
    }

    // Brightness slider
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_brightness_changed(move |val| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.config.brightness = val.clamp(1, 100) as u8;
            if s.effect_mode {
                s.stop_dual_effect(&app, false);
                s.send_current_color(false);
            }
            s.refresh_static_ui(&app, false);
            s.send_current_brightness(true);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_brightness_committed(move |val| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.config.brightness = val.clamp(1, 100) as u8;
            s.save_config();
            s.refresh_static_ui(&app, false);
            s.send_current_brightness(true);
        });
    }

    // Quick Presets (apply / overwrite / toggle edit / reset)
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_preset_clicked(move |idx| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let i = idx as usize;
            if i >= s.config.presets.len() {
                return;
            }
            if s.preset_edit_mode {
                let rgb = s.config.rgb;
                s.config.presets[i].r = rgb.r;
                s.config.presets[i].g = rgb.g;
                s.config.presets[i].b = rgb.b;
                let name = preset_display_name(
                    s.resolved_lang,
                    &s.config.presets[i].id,
                    &s.config.presets[i].name,
                );
                let hex = rgb_to_hex(rgb);
                s.preset_edit_mode = false;
                s.save_config();
                s.refresh_presets_ui(&app);
                let msg = tr_fmt(
                    s.resolved_lang,
                    "toast.presetUpdated",
                    &[("name", &name), ("hex", &hex)],
                );
                s.show_toast(&app, msg, ToastKind::Success, 3000);
                return;
            }

            s.config.rgb = s.config.presets[i].rgb();
            let was_effect = s.effect_mode;
            if was_effect {
                s.stop_dual_effect(&app, false);
            }
            if !s.power {
                s.power = true;
                s.send_power(true);
            }
            s.refresh_static_ui(&app, true);
            s.refresh_presets_ui(&app);
            s.save_config();
            if was_effect
                && s.ble_snapshot.is_connected
                && s.ble_snapshot.active_profile == ProtocolProfile::ElkBledom
            {
                s.send_current_brightness(false);
            }
            s.send_current_color(false);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_preset_edit_toggled(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.preset_edit_mode = !s.preset_edit_mode;
            s.refresh_presets_ui(&app);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_preset_reset_clicked(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.config.presets = default_presets();
            s.preset_edit_mode = false;
            s.save_config();
            s.refresh_presets_ui(&app);
            let msg = tr(s.resolved_lang, "toast.presetsReset").to_string();
            s.show_toast(&app, msg, ToastKind::Info, 3000);
        });
    }

    // Dynamic Effects: Start/Stop & Swap
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_effect_toggle_clicked(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            if s.effect_mode && s.power {
                s.stop_dual_effect(&app, true);
            } else {
                s.start_dual_effect(&app, true);
            }
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_effect_swap_clicked(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let cfg = &mut s.config;
            std::mem::swap(&mut cfg.effect_color1, &mut cfg.effect_color2);
            s.sync_effect_shared(false, true);
            s.save_config();
            s.refresh_effects_ui(&app, true);
            let msg = tr(s.resolved_lang, "toast.colorsSwapped").to_string();
            s.show_toast(&app, msg, ToastKind::Info, 2000);
        });
    }

    // Slot 1 & Slot 2 controls
    wire_slot_callbacks(app, state, true);
    wire_slot_callbacks(app, state, false);

    // Slot Color Picker modal callbacks
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_slot_picker_wheel(move |x, y, size, _is_final| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let (hue, sat) = wheel_coords_to_hsv(x, y, size, 16.0);
            let rgb = hsv_to_rgb(hue, sat, 1.0);
            app.set_slot_picker_hue(hue);
            app.set_slot_picker_sat(sat);
            if rgb != s.slot_picker_rgb {
                s.slot_picker_rgb = rgb;
                app.set_slot_picker_color(to_slint_color(rgb));
                app.set_slot_picker_hex(rgb_to_hex(rgb).into());
            }
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_slot_picker_hex_committed(move |raw| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            if let Some(rgb) = hex_to_rgb(&raw) {
                s.slot_picker_rgb = rgb;
                let hsv = rgb_to_hsv(rgb);
                if hsv.s > 0.005 {
                    app.set_slot_picker_hue(hsv.h);
                }
                app.set_slot_picker_sat(hsv.s);
                app.set_slot_picker_color(to_slint_color(rgb));
                app.set_slot_picker_hex(rgb_to_hex(rgb).into());
            } else {
                app.set_slot_picker_hex(rgb_to_hex(s.slot_picker_rgb).into());
            }
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_slot_picker_applied(move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let rgb = s.slot_picker_rgb;
            if let Some(target) = s.slot_picker_target.take() {
                match target {
                    ActiveSlotPicker::Slot1 => {
                        s.config.effect_color1.r = rgb.r;
                        s.config.effect_color1.g = rgb.g;
                        s.config.effect_color1.b = rgb.b;
                    }
                    ActiveSlotPicker::Slot2 => {
                        s.config.effect_color2.r = rgb.r;
                        s.config.effect_color2.g = rgb.g;
                        s.config.effect_color2.b = rgb.b;
                    }
                }
                s.sync_effect_shared(false, true);
                s.save_config();
                s.refresh_effects_ui(&app, true);
            }
            app.set_slot_picker_open(false);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_slot_picker_cancelled(move || {
            if let Some(app) = weak.upgrade() {
                st.borrow_mut().slot_picker_target = None;
                app.set_slot_picker_open(false);
            }
        });
    }

    // Speed slider
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_speed_changed(move |val| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.config.speed = val.clamp(1, 100) as u8;
            s.sync_effect_shared(false, false);
            s.refresh_effects_ui(&app, false);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_speed_committed(move |val| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            s.config.speed = val.clamp(1, 100) as u8;
            s.sync_effect_shared(false, false);
            s.save_config();
            s.refresh_effects_ui(&app, false);
        });
    }

    // Favorite Effects (save / load without autostart / overwrite / delete)
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_fav_save_submitted(move |raw_name| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let trimmed = raw_name.trim();
            let name: String = if trimmed.is_empty() {
                let idx = (s.config.favorite_effects.len() + 1).to_string();
                tr_fmt(s.resolved_lang, "effects.favDefaultName", &[("index", &idx)])
            } else {
                trimmed.chars().take(36).collect()
            };
            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            let entry = FavoriteEffect {
                id: format!("fx_{ts}_{}", s.config.favorite_effects.len()),
                name: name.clone(),
                color1: s.config.effect_color1,
                color2: s.config.effect_color2,
                speed: s.config.speed,
            };
            s.selected_favorite_id = Some(entry.id.clone());
            s.config.favorite_effects.insert(0, entry);
            s.save_config();
            app.set_fav_form_open(false);
            app.set_fav_name_draft(SharedString::new());
            s.refresh_favorites_ui(&app);
            let msg = tr_fmt(s.resolved_lang, "toast.favSaved", &[("name", &name)]);
            s.show_toast(&app, msg, ToastKind::Success, 3200);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_fav_load_clicked(move |fx_id| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let id_str = fx_id.to_string();
            let Some(fx) = s
                .config
                .favorite_effects
                .iter()
                .find(|item| item.id == id_str)
                .cloned()
            else {
                return;
            };
            // Load into editor WITHOUT auto-starting (exact parity with js/app.js)
            s.config.effect_color1 = fx.color1;
            s.config.effect_color2 = fx.color2;
            s.config.speed = fx.speed;
            s.selected_favorite_id = Some(fx.id);
            if s.effect_mode {
                s.stop_dual_effect(&app, true);
            }
            s.sync_effect_shared(false, true);
            s.save_config();
            s.refresh_effects_ui(&app, true);
            s.refresh_favorites_ui(&app);
            let msg = tr_fmt(s.resolved_lang, "toast.favLoaded", &[("name", &fx.name)]);
            s.show_toast(&app, msg, ToastKind::Info, 3200);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_fav_update_clicked(move |fx_id| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let id_str = fx_id.to_string();
            let c1 = s.config.effect_color1;
            let c2 = s.config.effect_color2;
            let spd = s.config.speed;
            let Some(fx) = s
                .config
                .favorite_effects
                .iter_mut()
                .find(|item| item.id == id_str)
            else {
                return;
            };
            fx.color1 = c1;
            fx.color2 = c2;
            fx.speed = spd;
            let name = fx.name.clone();
            s.selected_favorite_id = Some(id_str);
            s.save_config();
            s.refresh_favorites_ui(&app);
            let msg = tr_fmt(s.resolved_lang, "toast.favUpdated", &[("name", &name)]);
            s.show_toast(&app, msg, ToastKind::Success, 3000);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_fav_delete_clicked(move |fx_id| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let id_str = fx_id.to_string();
            let Some(pos) = s
                .config
                .favorite_effects
                .iter()
                .position(|item| item.id == id_str)
            else {
                return;
            };
            let removed = s.config.favorite_effects.remove(pos);
            if s.selected_favorite_id.as_deref() == Some(id_str.as_str()) {
                s.selected_favorite_id = None;
            }
            s.save_config();
            s.refresh_favorites_ui(&app);
            let msg = tr_fmt(
                s.resolved_lang,
                "toast.favDeleted",
                &[("name", &removed.name)],
            );
            s.show_toast(&app, msg, ToastKind::Info, 3000);
        });
    }

    // Channel Order Calibration
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_channel_order_selected(move |raw| {
            let Some(app) = weak.upgrade() else { return };
            let Some(order) = ChannelOrder::from_str_opt(&raw) else {
                return;
            };
            let mut s = st.borrow_mut();
            s.config.channel_order = order;
            s.sync_effect_shared(false, true);
            s.save_config();
            s.refresh_channel_order_ui(&app);
            let msg = tr_fmt(
                s.resolved_lang,
                "toast.channelOrder",
                &[("order", order.as_str())],
            );
            s.show_toast(&app, msg, ToastKind::Info, 2200);
            if s.ble_snapshot.is_connected && s.power && !s.effect_mode {
                s.send_current_color(false);
            }
        });
    }

    // Sleep Timer
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_timer_quick_clicked(move |mins| {
            let Some(app) = weak.upgrade() else { return };
            st.borrow_mut().start_sleep_timer(&app, mins as i64);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_timer_custom_started(move |raw| {
            let Some(app) = weak.upgrade() else { return };
            let parsed = raw.trim().parse::<i64>().unwrap_or(-1);
            st.borrow_mut().start_sleep_timer(&app, parsed);
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_timer_cancelled(move || {
            let Some(app) = weak.upgrade() else { return };
            st.borrow_mut().cancel_sleep_timer(&app, false);
        });
    }

    // Settings Modal
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_settings_opened(move || {
            let Some(app) = weak.upgrade() else { return };
            app.set_clear_confirm_open(false);
            st.borrow().refresh_settings_hints(&app);
            app.set_settings_open(true);
        });
    }
    {
        let weak = app.as_weak();
        app.on_settings_closed(move || {
            if let Some(app) = weak.upgrade() {
                app.set_settings_open(false);
                app.set_clear_confirm_open(false);
            }
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_theme_mode_selected(move |mode_int| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let mode = theme_mode_from_int(mode_int);
            if s.config.theme == mode {
                return;
            }
            s.config.theme = mode;
            s.apply_theme(&app);
            s.save_config();
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_language_mode_selected(move |mode_int| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let mode = lang_mode_from_int(mode_int);
            if s.config.language == mode {
                return;
            }
            s.config.language = mode;
            s.apply_language(&app);
            s.save_config();
        });
    }
    {
        let st = state.clone();
        app.on_auto_reconnect_toggled(move |enabled| {
            let mut s = st.borrow_mut();
            s.config.auto_reconnect = enabled;
            let _ = s.ble_cmd_tx.send(BleCommand::SetAutoReconnect(enabled));
            s.save_config();
        });
    }
    {
        let weak = app.as_weak();
        let st = state.clone();
        app.on_clear_config_confirmed(move || {
            let Some(app) = weak.upgrade() else { return };
            st.borrow_mut().clear_all_config(&app);
        });
    }
}

fn wire_slot_callbacks(app: &AppWindow, state: &Rc<RefCell<AppState>>, is_slot1: bool) {
    let from_wheel = {
        let weak = app.as_weak();
        let st = state.clone();
        move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let rgb = s.config.rgb;
            let b = s.config.brightness;
            let slot = EffectColorSlot::new(rgb.r, rgb.g, rgb.b, b);
            if is_slot1 {
                s.config.effect_color1 = slot;
            } else {
                s.config.effect_color2 = slot;
            }
            s.sync_effect_shared(false, true);
            s.save_config();
            s.refresh_effects_ui(&app, true);
            let label = tr(
                s.resolved_lang,
                if is_slot1 {
                    "effects.color1"
                } else {
                    "effects.color2"
                },
            );
            s.show_toast(
                &app,
                format!("{label}: {} ({b}%)", rgb_to_hex(rgb)),
                ToastKind::Success,
                2200,
            );
        }
    };

    let swatch_clicked = {
        let weak = app.as_weak();
        let st = state.clone();
        move || {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let rgb = if is_slot1 {
                s.config.effect_color1.rgb()
            } else {
                s.config.effect_color2.rgb()
            };
            s.slot_picker_target = Some(if is_slot1 {
                ActiveSlotPicker::Slot1
            } else {
                ActiveSlotPicker::Slot2
            });
            s.slot_picker_rgb = rgb;
            let hsv = rgb_to_hsv(rgb);
            let title = tr(
                s.resolved_lang,
                if is_slot1 {
                    "effects.pickColor1Title"
                } else {
                    "effects.pickColor2Title"
                },
            );
            app.set_slot_picker_title(title.into());
            app.set_slot_picker_hue(hsv.h);
            app.set_slot_picker_sat(hsv.s);
            app.set_slot_picker_color(to_slint_color(rgb));
            app.set_slot_picker_hex(rgb_to_hex(rgb).into());
            app.set_slot_picker_open(true);
        }
    };

    let hex_committed = {
        let weak = app.as_weak();
        let st = state.clone();
        move |raw: SharedString| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let cur_rgb = if is_slot1 {
                s.config.effect_color1.rgb()
            } else {
                s.config.effect_color2.rgb()
            };
            let cur_hex = rgb_to_hex(cur_rgb);
            if raw.trim().eq_ignore_ascii_case(&cur_hex) {
                if is_slot1 {
                    app.set_effect_color1_hex(cur_hex.into());
                } else {
                    app.set_effect_color2_hex(cur_hex.into());
                }
                return;
            }
            let Some(parsed) = hex_to_rgb(&raw) else {
                if is_slot1 {
                    app.set_effect_color1_hex(cur_hex.into());
                } else {
                    app.set_effect_color2_hex(cur_hex.into());
                }
                let msg = tr_fmt(
                    s.resolved_lang,
                    "toast.invalidHex",
                    &[("example", "#FF6A00")],
                );
                s.show_toast(&app, msg, ToastKind::Warn, 3000);
                return;
            };
            if is_slot1 {
                s.config.effect_color1.r = parsed.r;
                s.config.effect_color1.g = parsed.g;
                s.config.effect_color1.b = parsed.b;
            } else {
                s.config.effect_color2.r = parsed.r;
                s.config.effect_color2.g = parsed.g;
                s.config.effect_color2.b = parsed.b;
            }
            s.sync_effect_shared(false, true);
            s.save_config();
            s.refresh_effects_ui(&app, true);
        }
    };

    let bright_changed = {
        let weak = app.as_weak();
        let st = state.clone();
        move |val: i32| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let b = val.clamp(1, 100) as u8;
            if is_slot1 {
                s.config.effect_color1.brightness = b;
            } else {
                s.config.effect_color2.brightness = b;
            }
            s.sync_effect_shared(false, true);
            s.refresh_effects_ui(&app, false);
        }
    };

    let bright_committed = {
        let weak = app.as_weak();
        let st = state.clone();
        move |val: i32| {
            let Some(app) = weak.upgrade() else { return };
            let mut s = st.borrow_mut();
            let b = val.clamp(1, 100) as u8;
            if is_slot1 {
                s.config.effect_color1.brightness = b;
            } else {
                s.config.effect_color2.brightness = b;
            }
            s.sync_effect_shared(false, true);
            s.save_config();
            s.refresh_effects_ui(&app, false);
        }
    };

    if is_slot1 {
        app.on_effect_slot1_from_wheel(from_wheel);
        app.on_effect_slot1_swatch_clicked(swatch_clicked);
        app.on_effect_slot1_hex_committed(hex_committed);
        app.on_effect_slot1_brightness_changed(bright_changed);
        app.on_effect_slot1_brightness_committed(bright_committed);
    } else {
        app.on_effect_slot2_from_wheel(from_wheel);
        app.on_effect_slot2_swatch_clicked(swatch_clicked);
        app.on_effect_slot2_hex_committed(hex_committed);
        app.on_effect_slot2_brightness_changed(bright_changed);
        app.on_effect_slot2_brightness_committed(bright_committed);
    }
}

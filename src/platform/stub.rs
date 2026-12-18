use crate::config::{ResolvedTheme, WorkArea};

pub struct SingleInstanceInner;

pub fn acquire_single_instance() -> Option<SingleInstanceInner> {
    Some(SingleInstanceInner)
}

pub fn register_main_window(_window: &slint::Window) {}

pub fn apply_window_theme(_window: &slint::Window, _theme: ResolvedTheme) {}

pub fn detect_os_theme() -> ResolvedTheme {
    ResolvedTheme::Dark
}

pub fn get_work_areas() -> Vec<WorkArea> {
    Vec::new()
}

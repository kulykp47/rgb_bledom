use crate::config::{ResolvedTheme, WorkArea};

#[cfg(windows)]
mod windows;
#[cfg(not(windows))]
mod stub;

#[cfg(windows)]
use self::windows as imp;
#[cfg(not(windows))]
use self::stub as imp;

/// RAII handle keeping the OS single-instance lock alive for the lifetime of the process.
pub struct SingleInstanceGuard {
    _inner: imp::SingleInstanceInner,
}

/// Attempts to acquire the single-instance application lock.
///
/// Returns `None` if another instance is already running (after attempting to focus its window).
pub fn acquire_single_instance() -> Option<SingleInstanceGuard> {
    imp::acquire_single_instance().map(|inner| SingleInstanceGuard { _inner: inner })
}

/// Registers the created Slint window with the OS so subsequent launches can find & activate it.
pub fn register_main_window(window: &slint::Window) {
    imp::register_main_window(window);
}

/// Synchronizes native window titlebar appearance (Windows DWM dark/light mode + caption color).
pub fn apply_window_theme(window: &slint::Window, theme: ResolvedTheme) {
    imp::apply_window_theme(window, theme);
}

/// Queries the current OS color theme (light or dark) before the first UI frame.
pub fn detect_os_theme() -> ResolvedTheme {
    imp::detect_os_theme()
}

/// Enumerates visible display work areas for safe saved-window-position restoration.
pub fn get_work_areas() -> Vec<WorkArea> {
    imp::get_work_areas()
}

use std::ffi::c_void;
use std::ptr::{null, null_mut};

use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows_sys::Win32::Foundation::{
    CloseHandle, ERROR_ALREADY_EXISTS, GetLastError, HANDLE, HWND, LPARAM, RECT,
};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_CAPTION_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DwmSetWindowAttribute,
};
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
};
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW,
};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetPropW, IsIconic, SW_RESTORE, SW_SHOW, SetForegroundWindow, SetPropW,
    ShowWindow,
};

use crate::config::{ResolvedTheme, WorkArea};

const MUTEX_NAME: &str = "Local\\io.github.kulykp47.rgbbledom.SingleInstance";
const WINDOW_PROP_NAME: &str = "RGB_BLEDOM_INSTANCE_V1";

pub struct SingleInstanceInner {
    handle: HANDLE,
}

impl Drop for SingleInstanceInner {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                CloseHandle(self.handle);
            }
        }
    }
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn extract_hwnd(window: &slint::Window) -> Option<HWND> {
    let wh = window.window_handle();
    let handle = wh.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(win32) => Some(win32.hwnd.get() as HWND),
        _ => None,
    }
}

unsafe extern "system" fn activate_existing_window_cb(hwnd: HWND, lparam: LPARAM) -> i32 {
    let prop_name = lparam as *const u16;
    let marker = unsafe { GetPropW(hwnd, prop_name) };
    if !marker.is_null() {
        unsafe {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            } else {
                ShowWindow(hwnd, SW_SHOW);
            }
            SetForegroundWindow(hwnd);
        }
        return 0; // Stop enumeration
    }
    1
}

pub fn acquire_single_instance() -> Option<SingleInstanceInner> {
    let wide_name = to_wide(MUTEX_NAME);
    unsafe {
        let handle = CreateMutexW(null(), 0, wide_name.as_ptr());
        if handle.is_null() {
            // Do not block startup if mutex creation unexpectedly fails
            return Some(SingleInstanceInner { handle: null_mut() });
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let prop_wide = to_wide(WINDOW_PROP_NAME);
            EnumWindows(
                Some(activate_existing_window_cb),
                prop_wide.as_ptr() as LPARAM,
            );
            CloseHandle(handle);
            return None;
        }
        Some(SingleInstanceInner { handle })
    }
}

pub fn register_main_window(window: &slint::Window) {
    let Some(hwnd) = extract_hwnd(window) else {
        return;
    };
    let prop_wide = to_wide(WINDOW_PROP_NAME);
    unsafe {
        SetPropW(hwnd, prop_wide.as_ptr(), 1usize as HANDLE);
    }
}

pub fn apply_window_theme(window: &slint::Window, theme: ResolvedTheme) {
    let Some(hwnd) = extract_hwnd(window) else {
        return;
    };
    let use_dark: i32 = match theme {
        ResolvedTheme::Dark => 1,
        ResolvedTheme::Light => 0,
    };

    unsafe {
        // Standard Win10 20H1+ / Win11 DWMWA_USE_IMMERSIVE_DARK_MODE (20)
        let hr = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&use_dark as *const i32).cast::<c_void>(),
            std::mem::size_of::<i32>() as u32,
        );
        if hr < 0 {
            // Legacy Win10 1903/1909 fallback attribute ID (19)
            let _ = DwmSetWindowAttribute(
                hwnd,
                19,
                (&use_dark as *const i32).cast::<c_void>(),
                std::mem::size_of::<i32>() as u32,
            );
        }

        // Best-effort Windows 11 custom titlebar caption tint matching canvas (#08090d / #f1f5f9).
        // COLORREF byte layout is 0x00BBGGRR.
        let caption_color: u32 = match theme {
            ResolvedTheme::Dark => 0x000D_0908,
            ResolvedTheme::Light => 0x00F9_F5F1,
        };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR as u32,
            (&caption_color as *const u32).cast::<c_void>(),
            std::mem::size_of::<u32>() as u32,
        );
    }
}

pub fn detect_os_theme() -> ResolvedTheme {
    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let value_name = to_wide("AppsUseLightTheme");
    let mut data: u32 = 0;
    let mut size: u32 = std::mem::size_of::<u32>() as u32;

    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            value_name.as_ptr(),
            RRF_RT_REG_DWORD,
            null_mut(),
            (&mut data as *mut u32).cast::<c_void>(),
            &mut size,
        )
    };

    if status == 0 && data == 1 {
        ResolvedTheme::Light
    } else {
        ResolvedTheme::Dark
    }
}

unsafe extern "system" fn enum_monitors_cb(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    lparam: LPARAM,
) -> i32 {
    let areas = unsafe { &mut *(lparam as *mut Vec<WorkArea>) };
    let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    if unsafe { GetMonitorInfoW(hmonitor, &mut info) } != 0 {
        let rc = info.rcWork;
        areas.push(WorkArea {
            x: rc.left,
            y: rc.top,
            width: rc.right - rc.left,
            height: rc.bottom - rc.top,
        });
    }
    1
}

pub fn get_work_areas() -> Vec<WorkArea> {
    let mut areas = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            null_mut(),
            null(),
            Some(enum_monitors_cb),
            (&mut areas as *mut Vec<WorkArea>) as LPARAM,
        );
    }
    areas
}

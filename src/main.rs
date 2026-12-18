#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rgb_bledom::app_controller;
use rgb_bledom::platform;

fn main() {
    // Enforce single-instance lock; if already running, activates existing window and exits.
    let Some(_instance_guard) = platform::acquire_single_instance() else {
        return;
    };

    if let Err(err) = app_controller::run_app() {
        eprintln!("RGB BLEDOM exited with UI error: {err}");
    }
}

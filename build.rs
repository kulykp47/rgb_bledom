fn main() {
    println!("cargo:rerun-if-changed=ui");
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=assets/icon.png");

    slint_build::compile("ui/app.slint").expect("Failed to compile Slint UI");

    #[cfg(windows)]
    {
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
            let mut res = winresource::WindowsResource::new();
            res.set_icon("assets/icon.ico");
            res.set("ProductName", "RGB BLEDOM");
            res.set(
                "FileDescription",
                "RGB BLEDOM — Portable Bluetooth LED Strip Controller",
            );
            res.set("OriginalFilename", "RGB BLEDOM.exe");
            res.set("LegalCopyright", "Copyright (c) kulykp47 — GPL-3.0-only");
            res.compile()
                .expect("Failed to embed Windows application icon and resources");
        }
    }
}

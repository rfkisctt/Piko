fn main() {
    // The exe's taskbar/tray icon is compiled in from icons/, and the resource
    // step does not watch that folder: without this, new icons keep the old
    // embedded mark until a clean build.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build();

    // tauri-build only links its manifest into bins, so a test binary that
    // pulls in comctl32 (the mock runtime does) starts with
    // STATUS_ENTRYPOINT_NOT_FOUND before the first test runs. `-tests` covers
    // integration tests under tests/ and leaves the app binary alone, which
    // already carries the same manifest as a resource.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}",
            manifest.display()
        );
    }
}

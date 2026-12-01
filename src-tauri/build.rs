fn main() {
    // The exe's taskbar/tray icon is compiled in from icons/, and the resource
    // step does not watch that folder: without this, new icons keep the old
    // embedded mark until a clean build.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}

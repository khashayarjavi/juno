//! Gives the Windows program JUNO's mark and name (D-1021): the taskbar, the task manager and the Start menu read them there.
#[cfg(windows)]
fn main() {
    println!("cargo:rerun-if-changed=icon/juno.ico");
    winresource::WindowsResource::new().set_icon("icon/juno.ico").set("ProductName", "JUNO").set("FileDescription", "JUNO").compile().expect("Windows' own resource compiler runs");
}

#[cfg(not(windows))]
fn main() {}

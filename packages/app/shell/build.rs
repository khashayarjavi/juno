//! Gives the Windows program JUNO's mark and name (D-1021): the taskbar, the task manager and the Start menu read them there.
//! The manifest asks for Windows' current controls, which the window of a start is made of (D-788): without it the program
//! would not load at all.
#[cfg(windows)]
const MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness></windowsSettings></application>
</assembly>"#;

#[cfg(windows)]
fn main() {
    println!("cargo:rerun-if-changed=icon/juno.ico");
    winresource::WindowsResource::new().set_icon("icon/juno.ico").set("ProductName", "JUNO").set("FileDescription", "JUNO").set_manifest(MANIFEST).compile().expect("Windows' own resource compiler runs");
}

#[cfg(not(windows))]
fn main() {}

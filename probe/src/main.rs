use std::os::windows::ffi::OsStrExt;
type H = isize;
#[link(name = "kernel32")]
extern "system" {
    fn GetLongPathNameW(a: *const u16, b: *mut u16, n: u32) -> u32;
    fn CreateFileW(a: *const u16, access: u32, share: u32, s: *const u8, how: u32, flags: u32, t: H) -> H;
    fn GetFinalPathNameByHandleW(h: H, b: *mut u16, n: u32, flags: u32) -> u32;
    fn FindFirstFileW(a: *const u16, d: *mut u8) -> H;
    fn GetFileAttributesW(a: *const u16) -> u32;
    fn GetLastError() -> u32;
}
fn w(s: &std::ffi::OsStr) -> Vec<u16> { s.encode_wide().chain([0]).collect() }
fn main() {
    let cwd = std::env::current_dir().unwrap();
    let name = w(cwd.as_os_str());
    let mut buf = [0u16; 1024];
    unsafe {
        let n = GetLongPathNameW(name.as_ptr(), buf.as_mut_ptr(), 1024);
        let e = GetLastError();
        println!("cwd {:?}\n  long {} err {} {}", cwd, n, if n == 0 { e } else { 0 }, String::from_utf16_lossy(&buf[..n as usize]));
        let h = CreateFileW(name.as_ptr(), 0, 7, std::ptr::null(), 3, 0x0200_0000, 0);
        println!("  open {} err {}", h, if h == -1 { GetLastError() } else { 0 });
        for f in [0u32, 8, 1, 2, 4, 10, 12] {
            let n = GetFinalPathNameByHandleW(h, buf.as_mut_ptr(), 1024, f);
            let e = GetLastError();
            println!("  final flags {} -> {} err {} {}", f, n, if n == 0 { e } else { 0 }, String::from_utf16_lossy(&buf[..(n as usize).min(1023)]));
        }
        let mut data = [0u8; 1024];
        for p in cwd.ancestors() {
            let x = w(p.as_os_str());
            let a = GetFileAttributesW(x.as_ptr()); let ea = GetLastError();
            let f = FindFirstFileW(x.as_ptr(), data.as_mut_ptr()); let ef = GetLastError();
            println!("  {:?} attributes {} find {}", p, if a == u32::MAX { format!("err {ea}") } else { "ok".into() }, if f == -1 { format!("err {ef}") } else { "ok".into() });
        }
    }
}

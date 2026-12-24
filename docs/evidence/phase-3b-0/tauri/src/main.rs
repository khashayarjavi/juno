#![windows_subsystem = "windows"]
use std::io::{BufRead, BufReader, Write};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};
struct Service(Mutex<Box<dyn Write + Send>>);
#[tauri::command]
fn send(text: String, service: State<Service>) { let mut to = service.0.lock().unwrap(); let _ = writeln!(to, "{}", text); let _ = to.flush(); }
#[cfg(unix)]
fn connect(path: &str) -> (Box<dyn std::io::Read + Send>, Box<dyn Write + Send>) { let s = std::os::unix::net::UnixStream::connect(path).unwrap(); (Box::new(s.try_clone().unwrap()), Box::new(s)) }
// A synchronous pipe handle blocks a write while a read waits: the proof opens the pipe twice, once each way.
#[cfg(windows)]
fn connect(path: &str) -> (Box<dyn std::io::Read + Send>, Box<dyn Write + Send>) { let open = || std::fs::OpenOptions::new().read(true).write(true).open(path).unwrap(); let (r, mut w) = (open(), open()); writeln!(w, "{{\"writer\":true}}").unwrap(); (Box::new(r), Box::new(w)) }
fn main() {
  let (read, write) = connect(&std::env::var("PROOF_SOCKET").unwrap());
  tauri::Builder::default().manage(Service(Mutex::new(write))).invoke_handler(tauri::generate_handler![send]).setup(move |app| {
    let handle = app.app_handle().clone();
    std::thread::spawn(move || { for line in BufReader::new(read).lines() { match line { Ok(line) => { let _ = handle.emit("line", line); } Err(_) => break } } handle.exit(0); });
    Ok(())
  }).run(tauri::generate_context!()).unwrap();
}

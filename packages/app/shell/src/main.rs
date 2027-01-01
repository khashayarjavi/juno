//! The window of JUNO's desktop app (Phase 3B, D-1015): a driver of the shell's contract (`packages/app/src/shell.ts`).
//!
//! It decides nothing and knows nothing of JUNO. It shows the page it is told to, and while it is asked to a second one
//! in a window over it; it asks its starter for every file a page names, and passes texts between the two, each a line of
//! JSON on its standard input and output. The two pages share nothing (D-1018). It opens no port.
//!
//! What it does is said by its one argument (D-1021):
//!   juno-window                opens JUNO: shows at once that it starts (`starting.rs`, D-788), and starts the `juno app`
//!                              of the JUNO it belongs to, which starts it again with `--page`; where no screen is, as over
//!                              a line from afar, it opens nothing and exits 1;
//!   juno-window --page         the window, for its starter;
//!   juno-window --check        whether this system can show the window: exit 0, or why not;
//!   juno-window --say <text>   shows a text in the system's own message window.
#![windows_subsystem = "windows"]

mod starting;

use std::{
    borrow::Cow,
    collections::HashMap,
    fs::File,
    io::{BufRead, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
};

use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tao::{
    dpi::{LogicalSize, PhysicalPosition},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopWindowTarget},
    monitor::MonitorHandle,
    window::{Window, WindowBuilder},
};
use wry::{NewWindowResponse, PermissionResponse, RequestAsyncResponder, WebContext, WebView, WebViewBuilder, http::Response};

/// What the starter says.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Told {
    /// The first line: what to open.
    Open(First),
    /// A second window over the first; one at a time.
    Over(Page),
    /// The answer to a file the page asked for: its text, or its bytes in base64; without either there is none.
    File { id: u64, body: Option<String>, bytes: Option<String>, headers: Option<HashMap<String, String>> },
    /// A text for one of the two pages.
    Send { over: bool, text: String },
    OpenLink { id: u64, address: String },
    PickFolder { id: u64 },
    /// The system's own window for one file, of the kind named and with one of these endings.
    PickFile { id: u64, kind: String, endings: Vec<String> },
    /// Brings the window to the front of the screen.
    Front {},
    /// Closes the window over the first.
    CloseOver {},
    Close {},
}

/// A page and its window, and where the web view may keep what it needs while it runs.
#[derive(Deserialize)]
struct Page {
    start: String,
    title: String,
    width: f64,
    height: f64,
    data: PathBuf,
}

/// The first window, and what only it has.
#[derive(Deserialize)]
struct First {
    #[serde(flatten)]
    page: Page,
    /// The smallest it can be made: its width and its height.
    least: (f64, f64),
    /// Where it stood when it was last closed.
    stood: Option<Stood>,
    /// A file that is held while the window is open. Where another holds it, no second window opens.
    alone: PathBuf,
    /// The menu on top of the screen, where a system has one.
    menu: Vec<Menu>,
}

/// Where a window stands, and how large it is when it does not fill the screen.
#[derive(Clone, Copy, Deserialize, Serialize)]
struct Stood {
    x: i32,
    y: i32,
    width: f64,
    height: f64,
    maximized: bool,
}

#[derive(Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct Menu {
    title: String,
    /// `null` is a line between two.
    items: Vec<Option<Item>>,
}

/// One line of a menu: what the system calls what it does, and its key.
#[derive(Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct Item {
    title: String,
    does: String,
    key: String,
}

/// What the window says.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Say {
    Opened {},
    /// JUNO's window is open already, and this one is not opened.
    Elsewhere {},
    /// Where it stood, as it closes.
    Stood(Stood),
    File { id: u64, over: bool, address: String },
    Heard { over: bool, text: String },
    LinkOpened { id: u64, why: Option<String> },
    Picked { id: u64, path: Option<String> },
    /// The window over the first is there.
    OverOpened {},
    /// It is there no more, or it never came and why.
    OverClosed { why: Option<String> },
}

fn say(what: &Say) {
    let mut out = std::io::stdout().lock();
    // A starter that is gone hears nothing; its end is seen on the standard input.
    let _ = serde_json::to_writer(&mut out, what).map(|()| out.write_all(b"\n").and_then(|()| out.flush()));
}

enum Happened {
    Told(Told),
    /// A page has its port, and hears from now on.
    Ready { over: bool },
}

const SCHEME: &str = "juno";
/// Where a page stands: on Windows the web view turns a scheme of ours into an address of this form. The page over the
/// first stands somewhere else, so neither can reach the other.
const fn home(over: bool) -> &'static str {
    match (cfg!(windows), over) {
        (true, false) => "https://juno.app",
        (true, true) => "https://juno.over",
        (false, false) => "juno://app",
        (false, true) => "juno://over",
    }
}
const PORT: &str = include_str!("port.js");

/// Whether an address is the page's own: the only place its window ever shows.
fn at_home(over: bool, address: &str) -> bool {
    address.strip_prefix(home(over)).is_some_and(|rest| rest.starts_with('/'))
}

/// Where the window stands, as far as is known: said once, as it closes.
type Known = Arc<Mutex<Option<Stood>>>;

fn say_stood(known: &Known) {
    if let Some(stood) = known.lock().expect("no other holder of the place panics").take() {
        say(&Say::Stood(stood));
    }
}

/// Passes on what the starter says, until it says to close or is gone.
fn listen(proxy: Proxy, known: &Known, lines: std::io::Lines<std::io::BufReader<std::io::Stdin>>) {
    for line in lines {
        let Some(told) = line.ok().and_then(|line| serde_json::from_str(&line).ok()) else { break };
        if matches!(told, Told::Close {}) || proxy.send_event(Happened::Told(told)).is_err() {
            break;
        }
    }
    say_stood(known);
    // It ends here and not in the window's own loop, which may be held up: by a dialog, or by a web view that hangs.
    // Nothing is lost with it, because nothing of the page is kept.
    std::process::exit(0);
}

/// What a page asked for and has no answer to yet.
type Asked = Arc<Mutex<(u64, HashMap<u64, RequestAsyncResponder>)>>;
type Proxy = tao::event_loop::EventLoopProxy<Happened>;

/// A window with its page. The view goes before what it stands on.
struct Shown {
    view: WebView,
    _context: WebContext,
    window: Window,
    hears: bool,
    waiting: Vec<String>,
}

impl Shown {
    fn tell(&mut self, text: String) {
        if self.hears { tell(&self.view, &text) } else { self.waiting.push(text) }
    }

    fn ready(&mut self) {
        self.hears = true;
        self.waiting.drain(..).for_each(|text| tell(&self.view, &text));
    }
}

/// The screen the middle of a window's title stands on, if it still is there.
fn screen_of(Stood { x, y, width, .. }: Stood, target: &EventLoopWindowTarget<Happened>) -> Option<MonitorHandle> {
    target.available_monitors().find(|screen| {
        let (at, size) = (screen.position(), screen.size());
        let middle = f64::from(x) + width * screen.scale_factor() / 2.0;
        (f64::from(at.x)..f64::from(at.x) + f64::from(size.width)).contains(&middle) && (i64::from(at.y)..i64::from(at.y) + i64::from(size.height)).contains(&i64::from(y))
    })
}

/// Of a screen's height, what a window's title and the system's own bar take, in the system's points.
const BARS: f64 = 80.0;
/// On a Mac a window made to fit is kept this much narrower than the screen: one that covers what is left of the
/// screen counts as zoomed there, and where a zoomed window stands is not kept.
const SIDES: f64 = if cfg!(target_os = "macos") { 16.0 } else { 0.0 };

/// The first window as it is to be made: as large as it was, and where it was if that is still on a screen. One that
/// is larger than its screen is made to fit it, or the foot of the app, with what he writes in, lies under the system's
/// bar (D-801).
fn stands(making: WindowBuilder, wanted: (f64, f64), least: (f64, f64), stood: Option<Stood>, target: &EventLoopWindowTarget<Happened>) -> WindowBuilder {
    let making = marked(making.with_min_inner_size(LogicalSize::<f64>::from(least)));
    let there = stood.and_then(|stood| screen_of(stood, target));
    let (width, height) = stood.map_or(wanted, |stood| (stood.width, stood.height));
    let screen = there.clone().or_else(|| target.primary_monitor()).or_else(|| target.available_monitors().next());
    let fits = screen.as_ref().map_or((width, height), |screen| {
        let size = screen.size().to_logical::<f64>(screen.scale_factor());
        (width.min(size.width - SIDES), height.min(size.height - BARS))
    });
    let making = making.with_inner_size(LogicalSize::new(fits.0, fits.1)).with_maximized(stood.is_some_and(|stood| stood.maximized));
    match (stood, screen) {
        (_, Some(screen)) if fits != (width, height) => making.with_position(screen.position()),
        (Some(stood), _) if there.is_some() => making.with_position(PhysicalPosition::new(stood.x, stood.y)),
        _ => making,
    }
}

/// Where the window stands now. While it fills the screen or is put away that is where it stood `before`.
fn standing(window: &Window, before: Option<Stood>) -> Option<Stood> {
    if window.is_maximized() {
        return before.map(|stood| Stood { maximized: true, ..stood });
    }
    if window.is_minimized() || window.fullscreen().is_some() {
        return before;
    }
    let size = window.inner_size().to_logical::<f64>(window.scale_factor());
    let at = window.outer_position().ok()?;
    Some(Stood { x: at.x, y: at.y, width: size.width, height: size.height, maximized: false })
}

/// Shows a page in the window `making` becomes; `over`: the one over the first.
fn show(page: Page, target: &EventLoopWindowTarget<Happened>, over: bool, dress: impl FnOnce(WindowBuilder) -> WindowBuilder, asked: &Asked, ready: Proxy) -> Result<Shown, Box<dyn std::error::Error>> {
    let Page { start, title, width, height, data } = page;
    let window = dress(WindowBuilder::new().with_title(title).with_inner_size(LogicalSize::new(width, height))).build(target)?;
    let asking = Arc::clone(asked);
    let mut context = WebContext::new(Some(data));
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_asynchronous_custom_protocol(SCHEME.into(), move |_, request, responder| {
            let mut asking = asking.lock().expect("no other holder of the files panics");
            asking.0 += 1;
            let id = asking.0;
            asking.1.insert(id, responder);
            say(&Say::File { id, over, address: request.uri().path().to_owned() });
        })
        // In every frame, before any script of the page.
        .with_initialization_script(PORT)
        .with_ipc_handler(move |request| {
            let text = request.into_body();
            // `port.js` marks what it says itself with an `r`, and what the page says with a `t`.
            match text.strip_prefix('t') {
                Some(text) => say(&Say::Heard { over, text: text.to_owned() }),
                None => drop(ready.send_event(Happened::Ready { over })),
            }
        })
        .with_navigation_handler(move |address| at_home(over, &address))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_devtools(false)
        // Nothing of the page is kept, and nothing he types is offered to be: a key is typed here (B-1019).
        .with_incognito(true)
        .with_general_autofill_enabled(false)
        .with_url(format!("{}{start}", home(over)));
    // A file dropped on the window is the page's to take (D-783); on the window over it, it does nothing.
    let builder = if over { builder.with_drag_drop_handler(|_| true) } else { builder };
    let view = build(builder, &window)?;
    if over {
        window.set_focus();
        let _ = view.focus();
    }
    Ok(Shown { view, _context: context, window, hears: false, waiting: Vec::new() })
}

fn main() {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let words = words.iter().map(String::as_str).collect::<Vec<_>>();
    if !matches!(words[..], ["--check"]) && !screen() {
        fail(&"there is no screen here");
    }
    match words[..] {
        // A Mac takes the program his click opened for JUNO itself while it runs, and a second `open` of one that is on
        // its way out fails there. So it ends at once, and the window of a start is a process of its own (D-793).
        [] if cfg!(target_os = "macos") => start_outside_the_app(),
        [] | ["--start"] => match std::env::current_exe().ok().and_then(|here| juno_of(&here)) {
            Some(juno) => starting::open(juno),
            None => tell_him("JUNO did not open: its other files are not there. Run JUNO Setup again."),
        },
        ["--page"] => page(),
        ["--check"] => drop(wry::webview_version().unwrap_or_else(|error| fail(&error))),
        ["--say", text] => tell_him(text),
        _ => fail(&"usage: juno-window [--page | --check | --say <text>]"),
    }
}

/// The window of a start, in a process of its own made of the program in JUNO's folder, the one the page's window is made
/// of: another bundle than the one his click opened (`tools/pack.mjs`). Without it, of this program once more.
fn start_outside_the_app() {
    let spawned = std::env::current_exe().and_then(|here| {
        let inside = juno_of(&here)
            .and_then(|juno| Some(juno.parent()?.parent()?.join("app").join("dist").join("app").join("window").join("JUNO.app").join("Contents").join("MacOS").join("juno-window")))
            .filter(|program| program.is_file());
        let mut command = Command::new(inside.unwrap_or(here));
        command.arg("--start").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        by_itself(&mut command);
        command.spawn()
    });
    if let Err(error) = spawned {
        tell_him(&format!("JUNO did not open: {error}"));
    }
}

/// THE `juno` command of the JUNO a window's program lies in. Setup puts a copy of the program among a Mac's applications, and names the command beside it.
fn juno_of(program: &Path) -> Option<PathBuf> {
    let named = program.parent()?.parent()?.join("Resources").join("command");
    if let Ok(path) = std::fs::read_to_string(named) {
        return Some(PathBuf::from(path.trim_end_matches('\n')));
    }
    let name = if cfg!(windows) { "juno.cmd" } else { "juno" };
    program.ancestors().filter(|folder| folder.ends_with("app")).filter_map(Path::parent).map(|root| root.join("bin").join(name)).find(|path| path.is_file())
}

/// Lets the program go on without this one, with no console window of its own.
#[cfg(windows)]
fn by_itself(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn by_itself(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

fn tell_him(text: &str) {
    rfd::MessageDialog::new().set_title("JUNO").set_description(text).show();
}

/// Holds the file while this program runs; null where another does. The system lets go of it with the program, however it ends.
fn held(path: &Path) -> std::io::Result<Option<File>> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // Windows locks only a file that was opened to be read or written: one opened to be added to is refused.
    let file = File::options().create(true).read(true).write(true).truncate(false).open(path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}

fn page() {
    let mut lines = std::io::BufReader::new(std::io::stdin()).lines();
    let Some(Told::Open(told)) = lines.next().and_then(Result::ok).and_then(|line| serde_json::from_str(&line).ok()) else {
        eprintln!("juno-window: the first line does not say what to open");
        std::process::exit(2);
    };
    let First { page, least, stood, alone, menu } = told;
    let Some(_held) = held(&alone).unwrap_or_else(|error| fail(&error)) else {
        say(&Say::Elsewhere {});
        return;
    };
    let events = EventLoopBuilder::<Happened>::with_user_event().build();
    let proxy = events.create_proxy();
    let ready = events.create_proxy();
    let asked = Asked::default();
    let wanted = (page.width, page.height);
    let mut first = show(page, &events, false, |making| stands(making, wanted, least, stood, &events), &asked, ready.clone()).unwrap_or_else(|error| fail(&error));
    // On a Mac a window is made with its page at the place that was named, so its title stands above it.
    if let Some(stood) = stood.filter(|stood| cfg!(target_os = "macos") && !stood.maximized && screen_of(*stood, &events).is_some()) {
        first.window.set_outer_position(PhysicalPosition::new(stood.x, stood.y));
    }
    let mut second: Option<Shown> = None;
    let known = Known::new(Mutex::new(standing(&first.window, stood)));
    menus(&menu);
    let knows = Arc::clone(&known);
    std::thread::spawn(move || listen(proxy, &knows, lines));
    say(&Say::Opened {});

    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, window_id, .. } if window_id == first.window.id() => *flow = ControlFlow::Exit,
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => close(&mut second, &first.window),
            Event::WindowEvent { event: WindowEvent::Resized(_) | WindowEvent::Moved(_), window_id, .. } if window_id == first.window.id() => {
                let mut known = known.lock().expect("no other holder of the place panics");
                *known = standing(&first.window, *known);
            }
            Event::LoopDestroyed => say_stood(&known),
            Event::UserEvent(Happened::Ready { over: false }) => first.ready(),
            Event::UserEvent(Happened::Ready { over: true }) => drop(second.as_mut().map(Shown::ready)),
            Event::UserEvent(Happened::Told(told)) => match told {
                Told::Send { over: false, text } => first.tell(text),
                Told::Send { over: true, text } => drop(second.as_mut().map(|shown| shown.tell(text))),
                Told::File { id, body, bytes, headers } => {
                    let body = body.map(String::into_bytes).or_else(|| bytes.and_then(|written| BASE64_STANDARD.decode(written).ok()));
                    if let Some(responder) = asked.lock().expect("no other holder of the files panics").1.remove(&id) {
                        responder.respond(answer(body, headers.unwrap_or_default()));
                    }
                }
                Told::Over(page) => match show(page, target, true, |making| above(making.with_resizable(false).with_minimizable(false).with_maximizable(false), &first.window), &asked, ready.clone()) {
                    Ok(shown) => {
                        hold(&first.window, Some(&shown.window));
                        second = Some(shown);
                        say(&Say::OverOpened {});
                    }
                    Err(error) => say(&Say::OverClosed { why: Some(error.to_string()) }),
                },
                Told::Front {} => {
                    first.window.set_minimized(false);
                    second.as_ref().map_or(&first.window, |shown| &shown.window).set_focus();
                }
                Told::CloseOver {} => close(&mut second, &first.window),
                Told::OpenLink { id, address } => say(&Say::LinkOpened { id, why: open::that_detached(address).err().map(|error| error.to_string()) }),
                Told::PickFolder { id } => picked(id, rfd::AsyncFileDialog::new().set_parent(&first.window).pick_folder()),
                Told::PickFile { id, kind, endings } => picked(id, rfd::AsyncFileDialog::new().set_parent(&first.window).add_filter(kind, &endings).pick_file()),
                Told::Open(_) | Told::Close {} => {}
            },
            _ => {}
        }
    });
}

/// Takes the window over the first away, and says so once.
fn close(second: &mut Option<Shown>, first: &Window) {
    if let Some(shown) = second.take() {
        // Before it goes, so that the system gives the focus back to the first and not to another program.
        hold(first, None);
        drop(shown);
        first.set_focus();
        say(&Say::OverClosed { why: None });
    }
}

fn fail(why: &dyn std::fmt::Display) -> ! {
    eprintln!("juno-window: {why}");
    std::process::exit(1);
}

fn tell(view: &WebView, text: &str) {
    // A JSON text is a JavaScript text: what is told never becomes a script.
    let quoted = serde_json::to_string(text).expect("a text can always be written");
    let _ = view.evaluate_script(&format!("junoTell({quoted})"));
}

fn answer(body: Option<Vec<u8>>, headers: HashMap<String, String>) -> Response<Cow<'static, [u8]>> {
    let mut made = Response::builder().status(if body.is_some() { 200 } else { 404 });
    for (name, value) in headers {
        made = made.header(name, value);
    }
    made.body(Cow::Owned(body.unwrap_or_default())).unwrap_or_else(|_| {
        let mut refused = Response::new(Cow::Borrowed(&b""[..]));
        *refused.status_mut() = wry::http::StatusCode::INTERNAL_SERVER_ERROR;
        refused
    })
}

/// Waits for the system's own window over ours, and says what he picked when he is done.
fn picked(id: u64, picking: impl Future<Output = Option<rfd::FileHandle>> + Send + 'static) {
    std::thread::spawn(move || {
        let path = wait(picking).map(|picked| picked.path().to_string_lossy().into_owned());
        say(&Say::Picked { id, path });
    });
}

/// Waits for one thing on a thread of its own.
fn wait<T>(thing: impl Future<Output = T>) -> T {
    struct Here(std::thread::Thread);
    impl std::task::Wake for Here {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let mut thing = std::pin::pin!(thing);
    let waker = Arc::new(Here(std::thread::current())).into();
    let mut context = std::task::Context::from_waker(&waker);
    loop {
        if let std::task::Poll::Ready(done) = thing.as_mut().poll(&mut context) {
            return done;
        }
        std::thread::park();
    }
}

/// The mark of JUNO on the window: Windows takes it from the program (`build.rs`), a Mac from the folder the program lies
/// in, and Linux from JUNO's place among the programs, by the name the window goes by.
#[cfg(windows)]
fn marked(making: WindowBuilder) -> WindowBuilder {
    use tao::{platform::windows::{IconExtWindows, WindowBuilderExtWindows}, window::Icon};
    // The first of the program's own pictures. A program that was compiled without one has the system's.
    let mark = || Icon::from_resource(1, None).ok();
    making.with_window_icon(mark()).with_taskbar_icon(mark())
}

#[cfg(not(windows))]
fn marked(making: WindowBuilder) -> WindowBuilder {
    making
}

/// Whether a window can be shown from where this program was started. On Windows and a Mac the system says so itself, as the window is made.
#[cfg(any(windows, target_os = "macos"))]
fn screen() -> bool {
    true
}

#[cfg(not(any(windows, target_os = "macos")))]
fn screen() -> bool {
    // The name the window goes by is read as GTK starts.
    gtk::glib::set_prgname(Some("juno"));
    gtk::init().is_ok()
}

/// The menu of a Mac, which also brings the keys for copy and paste: without one they do nothing there.
#[cfg(not(target_os = "macos"))]
fn menus(_: &[Menu]) {}

#[cfg(target_os = "macos")]
fn menus(menus: &[Menu]) {
    use objc2::{MainThreadMarker, MainThreadOnly, runtime::Sel};
    use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
    use objc2_foundation::NSString;
    let here = MainThreadMarker::new().expect("the window's loop runs on the main thread");
    let bar = NSMenu::new(here);
    for Menu { title, items } in menus {
        let menu = NSMenu::initWithTitle(NSMenu::alloc(here), &NSString::from_str(title));
        for item in items {
            let Some(Item { title, does, key }) = item else {
                menu.addItem(&NSMenuItem::separatorItem(here));
                continue;
            };
            let Ok(does) = std::ffi::CString::new(does.as_str()) else { continue };
            // SAFETY: a name with no answerer is a line of the menu that is grey.
            unsafe { menu.addItemWithTitle_action_keyEquivalent(&NSString::from_str(title), Some(Sel::register(&does)), &NSString::from_str(key)) };
        }
        let top = NSMenuItem::new(here);
        top.setSubmenu(Some(&menu));
        bar.addItem(&top);
    }
    NSApplication::sharedApplication(here).setMainMenu(Some(&bar));
}

/// Has a window to be made stand over the first, for as long as it is there.
#[cfg(windows)]
fn above(making: WindowBuilder, first: &Window) -> WindowBuilder {
    use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
    making.with_owner_window(first.hwnd())
}

#[cfg(target_os = "macos")]
fn above(making: WindowBuilder, first: &Window) -> WindowBuilder {
    use tao::platform::macos::{WindowBuilderExtMacOS, WindowExtMacOS};
    making.with_parent_window(first.ns_window())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn above(making: WindowBuilder, first: &Window) -> WindowBuilder {
    use tao::platform::unix::{WindowBuilderExtUnix, WindowExtUnix};
    making.with_transient_for(first.gtk_window())
}

/// While the second window is there the first takes no click and no key. A Mac has no such state for a window of its own:
/// there the second only stays above the first.
#[cfg(windows)]
fn hold(first: &Window, over: Option<&Window>) {
    use tao::platform::windows::WindowExtWindows;
    first.set_enable(over.is_none());
}

#[cfg(target_os = "macos")]
fn hold(_: &Window, _: Option<&Window>) {}

#[cfg(not(any(windows, target_os = "macos")))]
fn hold(_: &Window, over: Option<&Window>) {
    use gtk::prelude::GtkWindowExt;
    use tao::platform::unix::WindowExtUnix;
    if let Some(over) = over {
        over.gtk_window().set_modal(true);
    }
}

#[cfg(windows)]
fn build(builder: WebViewBuilder, window: &Window) -> wry::Result<WebView> {
    use wry::WebViewBuilderExtWindows;
    builder.with_https_scheme(true).with_browser_accelerator_keys(false).build(window)
}

#[cfg(target_os = "macos")]
fn build(builder: WebViewBuilder, window: &Window) -> wry::Result<WebView> {
    use objc2::{MainThreadMarker, msg_send, runtime::NSObjectProtocol, sel};
    use objc2_web_kit::{WKWebViewConfiguration, WKWebsiteDataStore};
    use wry::WebViewBuilderExtMacos;
    let here = MainThreadMarker::new().expect("the window's loop runs on the main thread");
    // SAFETY: plain settings of a configuration that is made here and used by nothing yet.
    let configuration = unsafe {
        let configuration = WKWebViewConfiguration::new(here);
        // With a configuration of ours wry leaves the store to us: this one keeps nothing.
        configuration.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(here));
        // No content policy holds WebRTC, and a frame that is made and read at once has not seen `port.js`. WebKit's own
        // setting takes it from every frame; it has no public name, so it is asked for first.
        let preferences = configuration.preferences();
        if preferences.respondsToSelector(sel!(_setPeerConnectionEnabled:)) {
            let _: () = msg_send![&*preferences, _setPeerConnectionEnabled: false];
        } else {
            eprintln!("juno-window: this system's web view does not let WebRTC be turned off");
        }
        configuration
    };
    builder.with_webview_configuration(configuration).build(window)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn build(builder: WebViewBuilder, window: &Window) -> wry::Result<WebView> {
    use tao::platform::unix::WindowExtUnix;
    use wry::WebViewBuilderExtUnix;
    builder.build_gtk(window.default_vbox().expect("a window made here has its box"))
}

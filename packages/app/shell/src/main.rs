//! The window of JUNO's desktop app (Phase 3B, D-1015): a driver of the shell's contract (`packages/app/src/shell.ts`).
//!
//! It decides nothing and knows nothing of JUNO. It shows the page it is told to, and while it is asked to a second one
//! in a window over it; it asks its starter for every file a page names, and passes texts between the two, each a line of
//! JSON on its standard input and output. The two pages share nothing (D-1018). It opens no port.
#![windows_subsystem = "windows"]

use std::{
    borrow::Cow,
    collections::HashMap,
    io::{BufRead, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopWindowTarget},
    window::{Window, WindowBuilder},
};
use wry::{NewWindowResponse, PermissionResponse, RequestAsyncResponder, WebContext, WebView, WebViewBuilder, http::Response};

/// What the starter says.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Told {
    /// The first line: what to open.
    Open(Page),
    /// A second window over the first; one at a time.
    Over(Page),
    /// The answer to a file the page asked for; without a body there is none.
    File { id: u64, body: Option<String>, headers: Option<HashMap<String, String>> },
    /// A text for one of the two pages.
    Send { over: bool, text: String },
    OpenLink { id: u64, address: String },
    PickFolder { id: u64 },
    /// The system's own window for one file, of the kind named and with one of these endings.
    PickFile { id: u64, kind: String, endings: Vec<String> },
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

/// What the window says.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Say {
    Opened {},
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

/// Passes on what the starter says, until it says to close or is gone.
fn listen(proxy: Proxy, lines: std::io::Lines<std::io::BufReader<std::io::Stdin>>) {
    for line in lines {
        let Some(told) = line.ok().and_then(|line| serde_json::from_str(&line).ok()) else { break };
        if matches!(told, Told::Close {}) || proxy.send_event(Happened::Told(told)).is_err() {
            break;
        }
    }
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

fn show(page: Page, target: &EventLoopWindowTarget<Happened>, first: Option<&Window>, asked: &Asked, ready: Proxy) -> Result<Shown, Box<dyn std::error::Error>> {
    let over = first.is_some();
    let Page { start, title, width, height, data } = page;
    let mut making = WindowBuilder::new().with_title(title).with_inner_size(LogicalSize::new(width, height));
    if let Some(first) = first {
        making = above(making.with_resizable(false).with_minimizable(false).with_maximizable(false), first);
    }
    let window = making.build(target)?;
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
        // Dropping a file on the window does nothing.
        .with_drag_drop_handler(|_| true)
        .with_devtools(false)
        // Nothing of the page is kept, and nothing he types is offered to be: a key is typed here (B-1019).
        .with_incognito(true)
        .with_general_autofill_enabled(false)
        .with_url(format!("{}{start}", home(over)));
    let view = build(builder, &window)?;
    if over {
        window.set_focus();
        let _ = view.focus();
    }
    Ok(Shown { view, _context: context, window, hears: false, waiting: Vec::new() })
}

fn main() {
    let mut lines = std::io::BufReader::new(std::io::stdin()).lines();
    let Some(Told::Open(page)) = lines.next().and_then(Result::ok).and_then(|line| serde_json::from_str(&line).ok()) else {
        eprintln!("juno-window: the first line does not say what to open");
        std::process::exit(2);
    };
    let events = EventLoopBuilder::<Happened>::with_user_event().build();
    let proxy = events.create_proxy();
    let ready = events.create_proxy();
    let asked = Asked::default();
    let mut first = show(page, &events, None, &asked, ready.clone()).unwrap_or_else(|error| fail(&error));
    let mut second: Option<Shown> = None;
    std::thread::spawn(move || listen(proxy, lines));
    say(&Say::Opened {});

    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, window_id, .. } if window_id == first.window.id() => *flow = ControlFlow::Exit,
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => close(&mut second, &first.window),
            Event::UserEvent(Happened::Ready { over: false }) => first.ready(),
            Event::UserEvent(Happened::Ready { over: true }) => drop(second.as_mut().map(Shown::ready)),
            Event::UserEvent(Happened::Told(told)) => match told {
                Told::Send { over: false, text } => first.tell(text),
                Told::Send { over: true, text } => drop(second.as_mut().map(|shown| shown.tell(text))),
                Told::File { id, body, headers } => {
                    if let Some(responder) = asked.lock().expect("no other holder of the files panics").1.remove(&id) {
                        responder.respond(answer(body, headers.unwrap_or_default()));
                    }
                }
                Told::Over(page) => match show(page, target, Some(&first.window), &asked, ready.clone()) {
                    Ok(shown) => {
                        hold(&first.window, Some(&shown.window));
                        second = Some(shown);
                        say(&Say::OverOpened {});
                    }
                    Err(error) => say(&Say::OverClosed { why: Some(error.to_string()) }),
                },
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

fn answer(body: Option<String>, headers: HashMap<String, String>) -> Response<Cow<'static, [u8]>> {
    let mut made = Response::builder().status(if body.is_some() { 200 } else { 404 });
    for (name, value) in headers {
        made = made.header(name, value);
    }
    made.body(Cow::Owned(body.unwrap_or_default().into_bytes())).unwrap_or_else(|_| {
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

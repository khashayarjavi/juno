//! The window of JUNO's desktop app (Phase 3B, D-1015): a driver of the shell's contract (`packages/app/src/shell.ts`).
//!
//! It decides nothing and knows nothing of JUNO. It shows the one page it is told to, asks its starter for every file the
//! page names, and passes texts between the two, each a line of JSON on its standard input and output. It opens no port.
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
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use wry::{NewWindowResponse, PermissionResponse, RequestAsyncResponder, WebContext, WebView, WebViewBuilder, http::Response};

/// What the starter says.
#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Told {
    /// The first line: what to open, and where the web view may keep what it needs while it runs.
    Open { start: String, title: String, width: f64, height: f64, data: PathBuf },
    /// The answer to a file the page asked for; without a body there is none.
    File { id: u64, body: Option<String>, headers: Option<HashMap<String, String>> },
    /// A text for the page.
    Send { text: String },
    OpenLink { id: u64, address: String },
    PickFolder { id: u64 },
    Close {},
}

/// What the window says.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Say {
    Opened {},
    File { id: u64, address: String },
    Heard { text: String },
    LinkOpened { id: u64, why: Option<String> },
    Folder { id: u64, path: Option<String> },
}

fn say(what: &Say) {
    let mut out = std::io::stdout().lock();
    // A starter that is gone hears nothing; its end is seen on the standard input.
    let _ = serde_json::to_writer(&mut out, what).map(|()| out.write_all(b"\n").and_then(|()| out.flush()));
}

enum Happened {
    Told(Told),
    /// The page has its port, and hears from now on.
    Ready,
}

const SCHEME: &str = "juno";
/// Where the page stands: on Windows the web view turns a scheme of ours into an address of this form.
const HOME: &str = if cfg!(windows) { "https://juno.app" } else { "juno://app" };
const PORT: &str = include_str!("port.js");

/// Whether an address is the page's own: the only place the window ever shows.
fn at_home(address: &str) -> bool {
    address.strip_prefix(HOME).is_some_and(|rest| rest.starts_with('/'))
}

/// Passes on what the starter says, until it says to close or is gone.
fn listen(proxy: tao::event_loop::EventLoopProxy<Happened>, lines: std::io::Lines<std::io::BufReader<std::io::Stdin>>) {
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

fn main() {
    let mut lines = std::io::BufReader::new(std::io::stdin()).lines();
    let Some(Told::Open { start, title, width, height, data }) = lines.next().and_then(Result::ok).and_then(|line| serde_json::from_str(&line).ok()) else {
        eprintln!("juno-window: the first line does not say what to open");
        std::process::exit(2);
    };
    let events = EventLoopBuilder::<Happened>::with_user_event().build();
    let proxy = events.create_proxy();
    let ready = events.create_proxy();
    let window = WindowBuilder::new().with_title(title).with_inner_size(LogicalSize::new(width, height)).build(&events).unwrap_or_else(|error| fail(&error));
    let asked: Arc<Mutex<(u64, HashMap<u64, RequestAsyncResponder>)>> = Arc::default();
    let asking = Arc::clone(&asked);
    let mut context = WebContext::new(Some(data));
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_asynchronous_custom_protocol(SCHEME.into(), move |_, request, responder| {
            let mut asking = asking.lock().expect("no other holder of the files panics");
            asking.0 += 1;
            let id = asking.0;
            asking.1.insert(id, responder);
            say(&Say::File { id, address: request.uri().path().to_owned() });
        })
        // In every frame, before any script of the page.
        .with_initialization_script(PORT)
        .with_ipc_handler(move |request| {
            let text = request.into_body();
            // `port.js` marks what it says itself with an `r`, and what the page says with a `t`.
            match text.strip_prefix('t') {
                Some(text) => say(&Say::Heard { text: text.to_owned() }),
                None => drop(ready.send_event(Happened::Ready)),
            }
        })
        .with_navigation_handler(|address| at_home(&address))
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_download_started_handler(|_, _| false)
        // Dropping a file on the window does nothing.
        .with_drag_drop_handler(|_| true)
        .with_devtools(false)
        // Nothing of the page is kept, and nothing he types is offered to be: a key is typed here (B-1019).
        .with_incognito(true)
        .with_general_autofill_enabled(false)
        .with_url(format!("{HOME}{start}"));
    let view = build(builder, &window).unwrap_or_else(|error| fail(&error));
    std::thread::spawn(move || listen(proxy, lines));
    say(&Say::Opened {});

    let mut hears = false;
    let mut waiting: Vec<String> = Vec::new();
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            Event::UserEvent(Happened::Ready) => {
                hears = true;
                waiting.drain(..).for_each(|text| tell(&view, &text));
            }
            Event::UserEvent(Happened::Told(told)) => match told {
                Told::Send { text } if hears => tell(&view, &text),
                Told::Send { text } => waiting.push(text),
                Told::File { id, body, headers } => {
                    if let Some(responder) = asked.lock().expect("no other holder of the files panics").1.remove(&id) {
                        responder.respond(answer(body, headers.unwrap_or_default()));
                    }
                }
                Told::OpenLink { id, address } => say(&Say::LinkOpened { id, why: open::that_detached(address).err().map(|error| error.to_string()) }),
                Told::PickFolder { id } => pick(id, &window),
                Told::Open { .. } | Told::Close {} => {}
            },
            _ => {}
        }
        // The view lives for as long as the window is there.
        let _ = &window;
    });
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

/// The system's own folder window, over ours; what he picked is said when he is done.
fn pick(id: u64, window: &tao::window::Window) {
    let picked = rfd::AsyncFileDialog::new().set_parent(window).pick_folder();
    std::thread::spawn(move || {
        let path = wait(picked).map(|folder| folder.path().to_string_lossy().into_owned());
        say(&Say::Folder { id, path });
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

#[cfg(windows)]
fn build(builder: WebViewBuilder, window: &tao::window::Window) -> wry::Result<WebView> {
    use wry::WebViewBuilderExtWindows;
    builder.with_https_scheme(true).with_browser_accelerator_keys(false).build(window)
}

#[cfg(target_os = "macos")]
fn build(builder: WebViewBuilder, window: &tao::window::Window) -> wry::Result<WebView> {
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
fn build(builder: WebViewBuilder, window: &tao::window::Window) -> wry::Result<WebView> {
    use tao::platform::unix::WindowExtUnix;
    use wry::WebViewBuilderExtUnix;
    builder.build_gtk(window.default_vbox().expect("a window made here has its box"))
}

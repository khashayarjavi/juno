//! The window of a start on macOS and Linux: a small page of its own in the system's web view, with no address it may
//! go to and nothing of JUNO's behind it.

use std::{
    path::Path,
    sync::mpsc::{Receiver, TryRecvError},
    time::{Duration, Instant},
};

use base64::prelude::{BASE64_STANDARD, Engine as _};
use tao::{
    dpi::LogicalSize,
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use wry::{NewWindowResponse, WebViewBuilder};

use super::{Log, News, Words, begin};

/// How often what the start says is looked at.
const LOOK: Duration = Duration::from_millis(100);

/// A second click here: the system brings an app that is open forward itself, or not at all.
pub fn front() -> bool {
    false
}

const PAGE: &str = r#"<!doctype html><meta charset="utf-8"><style>
body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:14px system-ui;background:#111418;color:#e8eaed;text-align:center;padding:0 24px;box-sizing:border-box}
img{width:64px;height:64px}h1{font-size:17px;margin:0}p{margin:0;white-space:pre-wrap;color:#aab0b8;overflow-wrap:anywhere}button{font:inherit;margin:0 4px;padding:6px 14px}
</style><img alt="JUNO" src="data:image/png;base64,SIGN"><h1></h1><p></p><div></div><script>
window.say=(rtl,main,words,buttons)=>{document.dir=rtl?"rtl":"ltr";const h=document.querySelector("h1"),p=document.querySelector("p"),d=document.querySelector("div");h.textContent=main;p.textContent=words;p.dir="auto";d.replaceChildren(...buttons.map(([id,text])=>{const b=document.createElement("button");b.textContent=text;b.onclick=()=>window.ipc.postMessage(id);return b}))};
window.ipc.postMessage("ready");
</script>"#;

enum Asked {
    Ready,
    Again,
    Close,
}

pub fn show(words: &Words, juno: &Path, log: &Path, mut said: Log) {
    let mut events = EventLoopBuilder::<Asked>::with_user_event().build();
    let proxy = events.create_proxy();
    let built = WindowBuilder::new().with_title("JUNO").with_inner_size(LogicalSize::new(420.0, 260.0)).with_resizable(false).with_always_on_top(true).build(&events);
    let window = match built {
        Ok(window) => window,
        // No window here: JUNO starts all the same, and says itself what fails.
        Err(error) => {
            said.say(&format!("no starting window could be shown: {error}"));
            drop(begin(juno, log).recv());
            return;
        }
    };
    let page = PAGE.replace("SIGN", &BASE64_STANDARD.encode(include_bytes!("../icon/juno.png")));
    let builder = WebViewBuilder::new()
        .with_html(page)
        .with_incognito(true)
        .with_devtools(false)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_ipc_handler(move |request| {
            let asked = match request.body().as_str() {
                "ready" => Asked::Ready,
                "again" => Asked::Again,
                _ => Asked::Close,
            };
            drop(proxy.send_event(asked));
        });
    let view = match super::super::build(builder, &window) {
        Ok(view) => view,
        Err(error) => {
            said.say(&format!("no starting window could be shown: {error}"));
            super::super::tell_him(&words.failed);
            return;
        }
    };
    let say = move |main: &str, more: &str, buttons: &[(&str, &str)]| {
        let told = serde_json::to_string(&(words.rtl, main, more, buttons)).expect("texts can always be written");
        let _ = view.evaluate_script(&format!("say(...{told})"));
    };
    let mut news: Option<Receiver<News>> = Some(begin(juno, log));
    let mut more = String::new();
    let mut failed: Option<String> = None;
    let mut up = false;
    let close = words.close.clone();
    let starting = move |say: &dyn Fn(&str, &str, &[(&str, &str)]), more: &str| say(&words.starting, more, &[("close", &close)]);
    use tao::platform::run_return::EventLoopExtRunReturn;
    events.run_return(|event, _, flow| {
        *flow = ControlFlow::WaitUntil(Instant::now() + LOOK);
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } | Event::UserEvent(Asked::Close) => *flow = ControlFlow::Exit,
            Event::UserEvent(Asked::Ready) => {
                said.say("starting window shown");
                up = true;
                match &failed {
                    None => starting(&say, &more),
                    Some(why) => say(&words.failed, why, &[("again", &words.again), ("close", &words.close)]),
                }
            }
            Event::UserEvent(Asked::Again) => {
                said.say("trying again");
                failed = None;
                more.clear();
                news = Some(begin(juno, log));
                starting(&say, &more);
            }
            // What the start says is taken only once the page can show it.
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) if up => loop {
                let Some(heard) = &news else { break };
                match heard.try_recv() {
                    Ok(News::Say(text)) => {
                        said.say(&text);
                        more = text;
                        starting(&say, &more);
                    }
                    Ok(News::Shown) => {
                        said.say("JUNO's window is up");
                        *flow = ControlFlow::Exit;
                        break;
                    }
                    Ok(News::Elsewhere) => {
                        said.say("JUNO was open already");
                        *flow = ControlFlow::Exit;
                        break;
                    }
                    Ok(News::Ended(why)) => {
                        said.say(&format!("failed: {}", why.replace('\n', " | ")));
                        say(&words.failed, &why, &[("again", &words.again), ("close", &words.close)]);
                        failed = Some(why);
                        news = None;
                    }
                    Err(TryRecvError::Empty | TryRecvError::Disconnected) => break,
                }
            },
            _ => {}
        }
    });
}

//! What his click shows before anything of JUNO runs (D-788): a window with JUNO's sign that says in words what happens,
//! says a failure there with a way on, and goes once JUNO's own window is up. A second click brings the window that is
//! there to the front.
//!
//! It decides nothing of JUNO. It starts `juno app --opened` and reads what that says on its standard output: a line
//! that begins with `juno-start: ` is for this window, any other is shown as it is (what an update says as it goes).

use std::{
    fs::OpenOptions,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc::{Receiver, Sender, channel},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::Deserialize;

#[cfg_attr(windows, path = "starting_windows.rs")]
#[cfg_attr(not(windows), path = "starting_page.rs")]
mod shown;

const MARK: &str = "juno-start: ";
/// What the child says last on its standard error, for the words of a failure.
const LAST_LINES: usize = 6;
/// How much of what it says is kept to find them in.
const KEPT_LINES: usize = 200;

/// The window's words, as the last JUNO that opened left them in his language; else these English ones.
#[derive(Deserialize)]
pub struct Words {
    pub starting: String,
    pub failed: String,
    #[cfg_attr(not(windows), allow(dead_code))]
    pub stuck: String,
    pub again: String,
    pub close: String,
    pub rtl: bool,
}

impl Words {
    fn read(root: &Path) -> Self {
        let kept = std::fs::read_to_string(root.join("terminal").join("starting.json")).ok().and_then(|text| serde_json::from_str(&text).ok());
        kept.unwrap_or_else(|| serde_json::from_str(include_str!("starting.json")).expect("JUNO's own words read"))
    }
}

/// What happens to the start, as the window hears it.
pub enum News {
    /// Words to show.
    Say(String),
    /// JUNO's window is up.
    Shown,
    /// Another holds JUNO's window.
    Elsewhere,
    /// The command ended before its window was up: what it said last.
    Ended(String),
}

/// The log of one start (`start.log`): each step with the milliseconds since the click, so a slow or a failed start says
/// where. The one before it is kept beside it.
pub struct Log {
    path: PathBuf,
    began: Instant,
}

impl Log {
    fn new(path: &Path) -> Self {
        let _ = std::fs::rename(path, path.with_extension("log.before"));
        Self { path: path.to_owned(), began: Instant::now() }
    }

    pub fn say(&mut self, what: &str) {
        let at = self.began.elapsed().as_millis();
        // Closed after each line: Windows tells those who watch the file of it only then.
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&self.path) {
            // In one write: whoever watches the file reads whole lines.
            let _ = file.write_all(format!("{at} {what}\n").as_bytes());
        }
    }
}

/// One start of `juno app --opened`, with what it says.
pub fn begin(juno: &Path, log: &Path) -> Receiver<News> {
    let (news, heard) = channel();
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis());
    let mut command = Command::new(juno);
    command.args(["app", "--opened"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    command.env("JUNO_START_LOG", log).env("JUNO_START_AT", at.to_string());
    if let Some(home) = std::env::home_dir() {
        command.current_dir(home);
    }
    super::by_itself(&mut command);
    match command.spawn() {
        Err(error) => drop(news.send(News::Ended(error.to_string()))),
        Ok(mut child) => {
            let (errors, said) = channel();
            if let Some(out) = child.stdout.take() {
                let news = news.clone();
                std::thread::spawn(move || lines(out, |line| heard_line(&news, line)));
            }
            if let Some(err) = child.stderr.take() {
                std::thread::spawn(move || lines(err, |line| drop(errors.send(line))));
            }
            std::thread::spawn(move || {
                let ended = child.wait();
                // What it said as it ended is still on its way. A program it left running may hold the pipe open for ever,
                // so what is here by then is what is taken.
                std::thread::sleep(Duration::from_millis(300));
                let mut kept: Vec<String> = said.try_iter().filter(|line| !line.trim().is_empty()).collect();
                kept.drain(..kept.len().saturating_sub(KEPT_LINES));
                let last = why_of(kept);
                let why = if last.is_empty() { ended.map_or_else(|error| error.to_string(), |status| status.to_string()) } else { last.join("\n") };
                drop(news.send(News::Ended(why)));
            });
        }
    }
    heard
}

/// What a person is shown of a failure: the line that names the error where there is one, else the last lines said.
fn why_of(mut said: Vec<String>) -> Vec<String> {
    if let Some(error) = said.iter().find(|line| line.starts_with("Error") || line.starts_with("TypeError") || line.starts_with("RangeError")) {
        return vec![error.clone()];
    }
    said.retain(|line| !line.starts_with("    at ") && !line.starts_with("Node.js v"));
    said.drain(..said.len().saturating_sub(LAST_LINES));
    said
}

fn lines(from: impl Read, mut take: impl FnMut(String)) {
    for line in BufReader::new(from).split(b'\n').map_while(Result::ok) {
        take(String::from_utf8_lossy(&line).trim_end_matches('\r').to_owned());
    }
}

fn heard_line(news: &Sender<News>, line: String) {
    let told = match line.strip_prefix(MARK) {
        Some("shown") => News::Shown,
        Some("elsewhere") => News::Elsewhere,
        Some(_) => return,
        None if line.trim().is_empty() => return,
        None => News::Say(line.trim().to_owned()),
    };
    drop(news.send(told));
}

/// His click. `juno`: the command of the JUNO this program belongs to.
pub fn open(juno: PathBuf) {
    // `<JUNO's folder>/bin/juno`.
    let Some(root) = juno.parent().and_then(Path::parent).map(Path::to_owned) else { return };
    // A click while another start is under way, or a window of JUNO is up: that one comes forward, and this ends.
    let held = super::held(&root.join("starting.lock"));
    if matches!(held, Ok(None)) {
        Log { path: root.join("start.log"), began: Instant::now() }.say("clicked again while JUNO starts");
        shown::front();
        return;
    }
    if shown::front() {
        return;
    }
    let words = Words::read(&root);
    let log = root.join("start.log");
    let mut said = Log::new(&log);
    said.say("clicked");
    shown::show(&words, &juno, &log, said);
    drop(held);
}

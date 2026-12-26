//! JUNO's own way to hold an AI's program on Windows, where Microsoft's program for it does not run (Phase 3A, D-760).
//!
//!   juno-box <request>         starts what the request names, and ends with it, with its exit code. Everything it started
//!                              is ended with it, and with this program: a job of Windows' holds them all;
//!   juno-box --at <drive> <folder> <program> [word …]
//!                              starts the program with a drive, as `J:`, that begins at the folder and that only it and
//!                              what it starts see (D-774). It runs inside Microsoft's box, held like the program itself;
//!   juno-box --undo <ledger>   takes back every right the ledger names, and the ledger with it.
//!
//! A request with a `name` starts the program in Windows' own container for apps: a program there reaches no network and,
//! of the person's files, only what the container was given. What it is given stands in the ledger before it is given, so
//! that it is taken back after a crash too. A request without a name holds nothing: the job alone (level Basic).
//! It needs no administrator, and decides nothing: what a program may use is JUNO's to say.
#![cfg_attr(not(windows), allow(dead_code))]

use serde::{Deserialize, Serialize};

#[derive(Deserialize, Default)]
struct Asked {
    /// The container's own name; none: no container.
    name: Option<String>,
    /// Where the rights given to it are written down.
    #[serde(default)]
    ledger: String,
    cwd: String,
    /// Each `NAME=value`.
    env: Vec<String>,
    words: Vec<String>,
    #[serde(default)]
    write: Vec<String>,
    #[serde(default)]
    read: Vec<String>,
    /// What lies in a folder of `write`, and may be read alone.
    #[serde(default)]
    keep: Vec<String>,
    /// What lies in a folder of `write`, and is closed.
    #[serde(default)]
    refuse: Vec<String>,
    /// Drives the container's programs see and nobody else does: each letter, as `J:`, with the folder it begins at.
    #[serde(default)]
    drives: Vec<(String, String)>,
    /// An empty file for a Windows whose own empty device lets no container in.
    #[serde(default)]
    nothing: String,
}

/// One line of the ledger: what was changed, and for a file or folder taken out of what it inherits, what it said before.
#[derive(Serialize, Deserialize, PartialEq)]
struct Given {
    path: String,
    was: Option<String>,
}

/// One word of a command line, as every program of Windows reads it.
fn quoted(word: &str) -> String {
    if !word.is_empty() && !word.contains([' ', '\t', '"']) {
        return word.into();
    }
    let (mut out, mut slashes) = (String::from("\""), 0);
    for sign in word.chars() {
        if sign == '\\' {
            slashes += 1;
            continue;
        }
        out.push_str(&"\\".repeat(if sign == '"' { slashes * 2 + 1 } else { slashes }));
        slashes = 0;
        out.push(sign);
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}

#[cfg(windows)]
mod held;
#[cfg(windows)]
mod rights;

/// What went wrong, in words: Windows' own number of it beside them.
#[cfg(windows)]
type Said<Good> = Result<Good, String>;

#[cfg(windows)]
fn main() {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let done = match &words[..] {
        [undo, ledger] if undo == "--undo" => rights::undo(ledger).map(|()| 0),
        [at, drive, folder, program @ ..] if at == "--at" && !program.is_empty() => std::env::current_dir()
            .map_err(|error| error.to_string())
            .and_then(|cwd| held::run(Asked { cwd: cwd.to_string_lossy().into(), words: program.to_vec(), drives: vec![(drive.clone(), folder.clone())], ..Asked::default() })),
        [request] => std::fs::read_to_string(request).map_err(|error| error.to_string()).and_then(|text| serde_json::from_str(&text).map_err(|error| error.to_string())).and_then(held::run),
        _ => Err("it takes one request".into()),
    };
    std::process::exit(done.unwrap_or_else(|why| {
        eprintln!("juno-box: {why}");
        125
    }))
}

#[cfg(not(windows))]
fn main() {}

#[cfg(test)]
mod tests {
    #[test]
    fn quotes_a_word_as_windows_reads_it() {
        for (word, line) in [("a", "a"), ("", "\"\""), ("a b", "\"a b\""), ("a\\", "a\\"), ("a b\\", "\"a b\\\\\""), ("a\"b", "\"a\\\"b\""), ("a\\\"b", "\"a\\\\\\\"b\"")] {
            assert_eq!(super::quoted(word), line);
        }
    }
}

//! The window of a start on Windows: Windows' own task dialog, which is up at once, needs no web view, writes every
//! script in its right direction, and is there also where the web view is what fails.

use std::{
    path::Path,
    sync::mpsc::{Receiver, TryRecvError},
};

use windows_sys::{
    Win32::{
        Foundation::{CloseHandle, HWND, LPARAM, S_OK, WPARAM},
        System::{
            LibraryLoader::GetModuleHandleW,
            Threading::{GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE, QueryFullProcessImageNameW, TerminateProcess},
        },
        UI::{
            Controls::{
                TASKDIALOG_BUTTON, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TDE_CONTENT, TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDF_CAN_BE_MINIMIZED, TDF_RTL_LAYOUT, TDF_SHOW_MARQUEE_PROGRESS_BAR,
                TDF_USE_HICON_MAIN, TDM_CLICK_BUTTON, TDM_SET_ELEMENT_TEXT, TDM_SET_PROGRESS_BAR_MARQUEE, TDN_CREATED, TDN_TIMER, TaskDialogIndirect,
            },
            WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY, EnumWindows, GetWindowThreadProcessId, HWND_TOPMOST, IDCANCEL, IsIconic, IsWindowVisible, LoadIconW, SW_RESTORE, SWP_NOMOVE, SWP_NOSIZE, SendMessageW, SetForegroundWindow, SetWindowPos, ShowWindow},
        },
    },
    core::{BOOL, HRESULT},
};

use super::{Log, News, Words, begin};

const AGAIN: i32 = 100;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// The visible windows of other processes of this very program file, each with its process.
fn ours() -> Vec<(HWND, u32)> {
    unsafe extern "system" fn each(window: HWND, to: LPARAM) -> BOOL {
        // SAFETY: `to` is the list `ours` gave, which lives until `EnumWindows` returns.
        let found = unsafe { &mut *(to as *mut Vec<(HWND, u32)>) };
        let mut process = 0;
        // SAFETY: plain questions about a window Windows just named.
        if unsafe { IsWindowVisible(window) != 0 && GetWindowThreadProcessId(window, &mut process) != 0 && process != GetCurrentProcessId() } && is_ours(process) {
            found.push((window, process));
        }
        1
    }
    let mut found: Vec<(HWND, u32)> = Vec::new();
    // SAFETY: the list outlives the call.
    unsafe { EnumWindows(Some(each), std::ptr::from_mut(&mut found) as LPARAM) };
    found
}

/// Whether a process runs this very program file: another copy of JUNO has windows of its own.
fn is_ours(process: u32) -> bool {
    let Ok(here) = std::env::current_exe() else { return false };
    // SAFETY: the handle is closed below; the buffer is as long as is said.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
        if handle.is_null() {
            return false;
        }
        let mut name = [0u16; 32_768];
        let mut length = name.len() as u32;
        let named = QueryFullProcessImageNameW(handle, 0, name.as_mut_ptr(), &mut length) != 0;
        CloseHandle(handle);
        named && same_file(Path::new(&String::from_utf16_lossy(&name[..length as usize])), &here)
    }
}

/// Whether two names are one file: Windows may write one path in more than one way (its short names, its case).
fn same_file(there: &Path, here: &Path) -> bool {
    match (std::fs::canonicalize(there), std::fs::canonicalize(here)) {
        (Ok(there), Ok(here)) => there.as_os_str().eq_ignore_ascii_case(here.as_os_str()),
        _ => false,
    }
}

/// Brings a window of JUNO's to the front, the one his click may take there; false when none is up.
pub fn front() -> bool {
    let Some(&(window, _)) = ours().first() else { return false };
    // SAFETY: plain calls on a window that was just there.
    unsafe {
        if IsIconic(window) != 0 {
            ShowWindow(window, SW_RESTORE);
        }
        SetForegroundWindow(window);
    }
    true
}

/// Ends the processes of this program that hold a window nobody sees: the way on from a JUNO that shows none.
fn end_others() {
    use windows_sys::Win32::System::ProcessStatus::EnumProcesses;
    let mut processes = [0u32; 8_192];
    let mut bytes = 0;
    // SAFETY: the list is as long as is said, and each handle is closed.
    unsafe {
        if EnumProcesses(processes.as_mut_ptr(), size_of_val(&processes) as u32, &mut bytes) == 0 {
            return;
        }
        for &process in &processes[..bytes as usize / size_of::<u32>()] {
            if process == GetCurrentProcessId() || !is_ours(process) {
                continue;
            }
            let handle = OpenProcess(PROCESS_TERMINATE, 0, process);
            if !handle.is_null() {
                TerminateProcess(handle, 1);
                CloseHandle(handle);
            }
        }
    }
}

/// What the dialog's own callback works with.
struct Starting<'a> {
    news: Receiver<News>,
    words: &'a Words,
    log: &'a mut Log,
    failed: Option<(String, bool)>,
    closing: bool,
}

/// JUNO's window is up: it comes to the front while this one still may hand the front on, and this one closes.
fn done(dialog: HWND, starting: &mut Starting, what: &str) {
    starting.log.say(what);
    front();
    close(dialog, starting);
}

fn close(dialog: HWND, starting: &mut Starting) {
    starting.closing = true;
    // SAFETY: the dialog is the one that calls.
    unsafe { SendMessageW(dialog, TDM_CLICK_BUTTON as u32, IDCANCEL as WPARAM, 0) };
}

unsafe extern "system" fn told(dialog: HWND, what: u32, _: WPARAM, _: LPARAM, data: isize) -> HRESULT {
    // SAFETY: `data` is the `Starting` that `show` holds for as long as the dialog is there.
    let starting = unsafe { &mut *(data as *mut Starting) };
    if what == TDN_CREATED as u32 {
        starting.log.say("starting window shown");
        // SAFETY: the dialog is the one that calls.
        unsafe { SendMessageW(dialog, TDM_SET_PROGRESS_BAR_MARQUEE as u32, 1, 0) };
        // It stays over JUNO's own window while that one is still blank.
        // SAFETY: the dialog is the one that calls.
        unsafe { SetWindowPos(dialog, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE) };
    }
    if what != TDN_TIMER as u32 || starting.closing {
        return S_OK;
    }
    loop {
        match starting.news.try_recv() {
            Ok(News::Say(text)) => {
                starting.log.say(&text);
                let text = wide(&text);
                // SAFETY: the text lives through the call, which copies it.
                unsafe { SendMessageW(dialog, TDM_SET_ELEMENT_TEXT as u32, TDE_CONTENT as WPARAM, text.as_ptr() as LPARAM) };
            }
            Ok(News::Shown) => done(dialog, starting, "JUNO's window is up"),
            Ok(News::Elsewhere) if !ours().is_empty() => done(dialog, starting, "JUNO was open already"),
            Ok(News::Elsewhere) => {
                starting.log.say("another holds JUNO's window and shows none");
                starting.failed = Some((starting.words.stuck.clone(), true));
                close(dialog, starting);
            }
            Ok(News::Ended(why)) => {
                // A JUNO from before this window says nothing when its own is up; it is seen on the screen.
                if ours().is_empty() {
                    starting.log.say(&format!("failed: {}", why.replace('\n', " | ")));
                    starting.failed = Some((why, false));
                    close(dialog, starting);
                } else {
                    done(dialog, starting, "JUNO's window is up");
                }
            }
            Err(TryRecvError::Empty | TryRecvError::Disconnected) => break,
        }
        if starting.closing {
            return S_OK;
        }
    }
    S_OK
}

/// One dialog with JUNO's sign; which button ended it.
fn dialog(words: &Words, main: &str, content: &str, buttons: &[(i32, &str)], timer: Option<&mut Starting>) -> i32 {
    let (title, main, content) = (wide("JUNO"), wide(main), wide(content));
    let texts: Vec<Vec<u16>> = buttons.iter().map(|(_, text)| wide(text)).collect();
    let listed: Vec<TASKDIALOG_BUTTON> = buttons.iter().zip(&texts).map(|(&(id, _), text)| TASKDIALOG_BUTTON { nButtonID: id, pszButtonText: text.as_ptr() }).collect();
    let mut flags = TDF_USE_HICON_MAIN | TDF_ALLOW_DIALOG_CANCELLATION | TDF_CAN_BE_MINIMIZED;
    if words.rtl {
        flags |= TDF_RTL_LAYOUT;
    }
    // SAFETY: the structure is plain numbers and pointers, and empty is a value of it.
    let mut config: TASKDIALOGCONFIG = unsafe { std::mem::zeroed() };
    config.cbSize = size_of::<TASKDIALOGCONFIG>() as u32;
    // SAFETY: this program's own module, and the first of its pictures: JUNO's mark (`build.rs`).
    config.Anonymous1 = TASKDIALOGCONFIG_0 { hMainIcon: unsafe { LoadIconW(GetModuleHandleW(std::ptr::null()), 1 as *const u16) } };
    config.pszWindowTitle = title.as_ptr();
    config.pszMainInstruction = main.as_ptr();
    config.pszContent = content.as_ptr();
    config.cButtons = listed.len() as u32;
    config.pButtons = listed.as_ptr();
    if let Some(starting) = timer {
        flags |= TDF_CALLBACK_TIMER | TDF_SHOW_MARQUEE_PROGRESS_BAR;
        config.pfCallback = Some(told);
        config.lpCallbackData = std::ptr::from_mut(starting) as isize;
    }
    config.dwFlags = flags;
    let mut pressed = IDCANCEL;
    // SAFETY: everything the structure points at lives until the call returns.
    let shown = unsafe { TaskDialogIndirect(&config, &mut pressed, std::ptr::null_mut(), std::ptr::null_mut()) };
    if shown == S_OK { pressed } else { 0 }
}

pub fn show(words: &Words, juno: &Path, log: &Path, mut said: Log) {
    loop {
        // SAFETY: lets the window JUNO opens come to the front, which this click may give away.
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
        let mut starting = Starting { news: begin(juno, log), words, log: &mut said, failed: None, closing: false };
        let pressed = dialog(words, &words.starting, "", &[(IDCANCEL, &words.close)], Some(&mut starting));
        if pressed == 0 {
            // No task dialog here: JUNO starts all the same, and says itself what fails.
            starting.log.say("no starting window could be shown");
        }
        let Some((why, stuck)) = starting.failed else { return };
        if dialog(words, &words.failed, &why, &[(AGAIN, &words.again), (IDCANCEL, &words.close)], None) != AGAIN {
            return;
        }
        said.say("trying again");
        if stuck {
            end_others();
        }
    }
}

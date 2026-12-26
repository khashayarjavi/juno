//! The program itself, and everything it starts: in one job of Windows', and in a container where the request names one.

use crate::{
    Asked, Said, quoted,
    rights::{container, give, nothing_is_open, wide},
};
use std::{
    ffi::c_void,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, *},
    System::{
        Console::*,
        IO::*,
        JobObjects::*,
        SystemServices::{JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO, JOB_OBJECT_MSG_NEW_PROCESS},
        Threading::*,
    },
};

#[repr(C)]
struct Words {
    length: u16,
    room: u16,
    at: *const u16,
}
#[repr(C)]
struct Object {
    length: u32,
    root: HANDLE,
    name: *const Words,
    attributes: u32,
    security: *const c_void,
    quality: *const c_void,
}
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtCreateDirectoryObject(made: *mut HANDLE, access: u32, object: *const Object) -> i32;
    fn NtCreateSymbolicLinkObject(made: *mut HANDLE, access: u32, object: *const Object, to: *const Words) -> i32;
    fn NtSetInformationProcess(process: HANDLE, class: i32, value: *const c_void, length: u32) -> i32;
}

const OBJECT_ALL: u32 = 0xF000F;
const LINK_ALL: u32 = 0xF0001;
const CASELESS: u32 = 0x40;
/// Which folder of names a process looks in before the system's: `ProcessDeviceMap`.
const NAMES_OF_A_PROCESS: i32 = 23;
/// Owner everything, containers and all others only looking.
const LOOKED_AT: &str = "D:(A;;GA;;;OW)(A;;GRGX;;;WD)(A;;GRGX;;;AC)";

/// A folder of names of JUNO's own for a container's programs. `\\.\pipe\` leads to the pipes a container may make: Node.js
/// makes one for each program it starts, under the system's name, is refused there, and asks again for ever (libuv before
/// 1.53). `NUL` leads to an empty file where the system's own empty device lets no container in. And each of `drives` leads to a
/// folder: a program that looks at every folder above its own finds none there it may not look at (D-773). It opens nothing:
/// who may use a file is asked of the file, by whatever name it is reached.
///
/// `inside`: this program is held itself (`--at`). What it makes then belongs to its own box by the system's own rules, and
/// that box has its pipes already. `git`: for git alone, which asks Windows for the full name of the folder it works in and
/// would leave its drive for that name. Windows' part that turns a folder into its drive's letter is not found there, so git
/// goes on with the name it has. Every other program finds it.
fn names(nothing: &str, drives: &[(String, String)], inside: bool, git: bool) -> Said<HANDLE> {
    unsafe {
        let mut rules: PSECURITY_DESCRIPTOR = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(LOOKED_AT).as_ptr(), SDDL_REVISION_1, &mut rules, null_mut()) == 0 {
            return Err(format!("rules for the container's names could not be made ({})", GetLastError()));
        }
        if inside {
            rules = null_mut();
        }
        let object = |root: HANDLE, name: *const Words| Object { length: size_of::<Object>() as u32, root, name, attributes: if name.is_null() { 0 } else { CASELESS }, security: rules, quality: null() };
        let mut folder: HANDLE = null_mut();
        let made = NtCreateDirectoryObject(&mut folder, OBJECT_ALL, &object(null_mut(), null()));
        if made < 0 {
            return Err(format!("a folder for the container's names could not be made ({made:#x})"));
        }
        let mut leads = if inside { vec![] } else { vec![("pipe", r"\Device\NamedPipe\LOCAL".to_string())] };
        if !nothing.is_empty() && !nothing_is_open() {
            std::fs::write(nothing, "").map_err(|error| format!("{nothing} could not be made: {error}"))?;
            leads.push(("NUL", format!(r"\GLOBAL??\{nothing}")));
        }
        if git {
            leads.push(("MountPointManager", r"\Device\JunoHasNone".to_string()));
        }
        leads.extend(drives.iter().map(|(letter, folder)| (letter.as_str(), format!(r"\GLOBAL??\{folder}"))));
        for (name, to) in leads {
            let (name, to) = (wide(name), wide(&to));
            let words = |text: &[u16]| Words { length: (text.len() as u16 - 1) * 2, room: text.len() as u16 * 2, at: text.as_ptr() };
            let (name, to) = (words(&name), words(&to));
            // It lives as long as this program holds it, which is as long as the container does.
            let mut link: HANDLE = null_mut();
            let made = NtCreateSymbolicLinkObject(&mut link, LINK_ALL, &object(folder, &name), &to);
            if made < 0 {
                return Err(format!("a name for the container could not be made ({made:#x})"));
            }
        }
        Ok(folder)
    }
}

/// The names for every program, and those for git.
#[derive(Clone, Copy)]
struct Names {
    all: usize,
    git: usize,
}

fn is_git(process: HANDLE) -> bool {
    let (mut path, mut length) = ([0u16; 1024], 1024u32);
    unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut length) != 0 && String::from_utf16_lossy(&path[..length as usize]).to_lowercase().ends_with("\\git.exe") }
}

fn give_names(process: HANDLE, names: Names) -> i32 {
    let names = (if is_git(process) { names.git } else { names.all }) as HANDLE;
    unsafe { NtSetInformationProcess(process, NAMES_OF_A_PROCESS, &names as *const _ as _, size_of::<HANDLE>() as u32) }
}

/// The job: whatever is in it ends when this program does, however it does.
fn job(contained: bool) -> Said<(HANDLE, HANDLE)> {
    unsafe {
        let (job, port) = (CreateJobObjectW(null(), null()), CreateIoCompletionPort(INVALID_HANDLE_VALUE, null_mut(), 0, 1));
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let told = JOBOBJECT_ASSOCIATE_COMPLETION_PORT { CompletionKey: null_mut(), CompletionPort: port };
        // The person's clipboard, windows, screen and session are none of a held program's.
        let screen = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: JOB_OBJECT_UILIMIT_HANDLES | JOB_OBJECT_UILIMIT_READCLIPBOARD | JOB_OBJECT_UILIMIT_WRITECLIPBOARD | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS | JOB_OBJECT_UILIMIT_GLOBALATOMS | JOB_OBJECT_UILIMIT_DESKTOP | JOB_OBJECT_UILIMIT_EXITWINDOWS,
        };
        let good = SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as _, size_of_val(&limits) as u32) != 0
            && SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, &told as *const _ as _, size_of_val(&told) as u32) != 0
            && (!contained || SetInformationJobObject(job, JobObjectBasicUIRestrictions, &screen as *const _ as _, size_of_val(&screen) as u32) != 0);
        if good { Ok((job, port)) } else { Err(format!("Windows made no job for the program ({})", GetLastError())) }
    }
}

/// Gives each program that starts in the container its names, which none inherits; ends once none is left.
fn watch(port: HANDLE, names: Option<Names>) {
    loop {
        let (mut what, mut key, mut which) = (0u32, 0usize, null_mut());
        if unsafe { GetQueuedCompletionStatus(port, &mut what, &mut key, &mut which, INFINITE) } == 0 || what == JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO {
            return;
        }
        let Some(names) = names.filter(|_| what == JOB_OBJECT_MSG_NEW_PROCESS) else { continue };
        unsafe {
            let process = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_INFORMATION, 0, which as usize as u32);
            // It ended in this moment, or it has the system's names alone, which hold no more than these.
            if !process.is_null() {
                give_names(process, names);
                CloseHandle(process);
            }
        }
    }
}

pub fn run(asked: Asked) -> Said<i32> {
    let sid = match &asked.name {
        None => None,
        Some(name) => {
            let sid = container(name)?;
            give(&asked, sid)?;
            Some(sid)
        }
    };
    let made = |git| names(&asked.nothing, &asked.drives, sid.is_none(), git).map(|folder| folder as usize);
    let names = if sid.is_some() || !asked.drives.is_empty() { Some(Names { all: made(false)?, git: made(true)? }) } else { None };
    let (job, port) = job(sid.is_some())?;
    unsafe {
        // The program gets this one's input and output, and nothing else that is open here.
        let ends = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE].map(|which| GetStdHandle(which));
        let mut handles: Vec<HANDLE> = vec![];
        for end in ends {
            SetHandleInformation(end, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
            if !handles.contains(&end) {
                handles.push(end);
            }
        }
        // No capability: no network, no library of the person's, no device.
        let capabilities = SECURITY_CAPABILITIES { AppContainerSid: sid.unwrap_or(null_mut()), Capabilities: null_mut(), CapabilityCount: 0, Reserved: 0 };
        let mut attributes: Vec<(u32, *const c_void, usize)> = vec![
            (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_ptr() as _, handles.len() * size_of::<HANDLE>()),
            (PROC_THREAD_ATTRIBUTE_JOB_LIST, &job as *const _ as _, size_of::<HANDLE>()),
        ];
        if sid.is_some() {
            attributes.push((PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities as *const _ as _, size_of_val(&capabilities)));
        }
        let mut size = 0usize;
        InitializeProcThreadAttributeList(null_mut(), attributes.len() as u32, 0, &mut size);
        let mut room = vec![0usize; size.div_ceil(size_of::<usize>())];
        let list = room.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        let mut good = InitializeProcThreadAttributeList(list, attributes.len() as u32, 0, &mut size) != 0;
        for (what, value, length) in attributes {
            good = good && UpdateProcThreadAttribute(list, 0, what as usize, value, length, null_mut(), null()) != 0;
        }
        if !good {
            return Err(format!("Windows took no word on how to start the program ({})", GetLastError()));
        }
        let mut start: STARTUPINFOEXW = std::mem::zeroed();
        start.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        [start.StartupInfo.hStdInput, start.StartupInfo.hStdOutput, start.StartupInfo.hStdError] = ends;
        start.lpAttributeList = list;
        let mut line = wide(&asked.words.iter().map(|word| quoted(word)).collect::<Vec<_>>().join(" "));
        let mut told = asked.env.clone();
        told.sort_by_key(|each| each.to_uppercase());
        let environment: Vec<u16> = told.iter().flat_map(|each| wide(each)).chain([0]).collect();
        // Without a word on it, the program gets what this one has.
        let environment = if asked.env.is_empty() { null() } else { environment.as_ptr() };
        let mut process: PROCESS_INFORMATION = std::mem::zeroed();
        if CreateProcessW(null(), line.as_mut_ptr(), null(), null(), 1, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED, environment as _, wide(&asked.cwd).as_ptr(), &start.StartupInfo, &mut process) == 0 {
            return Err(format!("{} did not start ({})", asked.words.first().map_or("the program", |word| word), GetLastError()));
        }
        if let Some(names) = names {
            let said = give_names(process.hProcess, names);
            if said < 0 {
                TerminateProcess(process.hProcess, 125);
                return Err(format!("the container's names could not be given to it ({said:#x})"));
            }
        }
        let port = port as usize;
        let watching = std::thread::spawn(move || watch(port as HANDLE, names));
        ResumeThread(process.hThread);
        WaitForSingleObject(process.hProcess, INFINITE);
        let mut code = 0u32;
        GetExitCodeProcess(process.hProcess, &mut code);
        // What it left behind ends now, and this program once none of it is there.
        TerminateJobObject(job, 1);
        let _ = watching.join();
        Ok(code as i32)
    }
}

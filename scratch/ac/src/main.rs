#![cfg_attr(not(windows), allow(unused))]
// Usage: juno-box <request>, whose lines are `<key> <value>`: name, cwd, env (many), write (many), read (many),
// refuse (many), keep (many), word (many); or juno-box --undo <request>.
#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() {
    std::process::exit(imp::run());
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use std::time::Instant;
    use windows_sys::Win32::Foundation::*;
    use windows_sys::Win32::Security::Authorization::*;
    use windows_sys::Win32::Security::Isolation::*;
    use windows_sys::Win32::Security::*;
    use windows_sys::Win32::Storage::FileSystem::*;
    use windows_sys::Win32::System::Console::*;
    use windows_sys::Win32::System::JobObjects::*;
    use windows_sys::Win32::System::IO::*;
    use windows_sys::Win32::System::Threading::*;

    fn wide(text: &str) -> Vec<u16> {
        std::ffi::OsStr::new(text).encode_wide().chain([0]).collect()
    }
    fn fail(what: &str, code: u32) -> ! {
        eprintln!("juno-box: {what}: {code:#x}");
        std::process::exit(125)
    }

    /// Changes what `sid` may do with `path` and all below it. Grants come after refusals, as Windows wants them.
    unsafe fn set(path: &str, sid: PSID, mode: ACCESS_MODE, rights: u32, below: bool) -> u32 {
        let name = wide(path);
        let (mut old, mut held): (*mut ACL, PSECURITY_DESCRIPTOR) = (null_mut(), null_mut());
        let said = unsafe { GetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), &mut old, null_mut(), &mut held) };
        if said != 0 {
            return said;
        }
        let entry = EXPLICIT_ACCESS_W {
            grfAccessPermissions: rights,
            grfAccessMode: mode,
            grfInheritance: if below { SUB_CONTAINERS_AND_OBJECTS_INHERIT } else { NO_INHERITANCE },
            Trustee: TRUSTEE_W { pMultipleTrustee: null_mut(), MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE, TrusteeForm: TRUSTEE_IS_SID, TrusteeType: TRUSTEE_IS_UNKNOWN, ptstrName: sid as *mut u16 },
        };
        let mut new: *mut ACL = null_mut();
        let said = unsafe { SetEntriesInAclW(1, &entry, old, &mut new) };
        if said != 0 {
            return said;
        }
        let said = unsafe { SetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), new, null()) };
        unsafe {
            LocalFree(new as _);
            LocalFree(held as _);
        }
        said
    }

    #[repr(C)]
    struct Words { length: u16, room: u16, at: *const u16 }
    #[repr(C)]
    struct Object { length: u32, root: HANDLE, name: *const Words, attributes: u32, security: *const c_void, quality: *const c_void }
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtCreateDirectoryObject(made: *mut HANDLE, access: u32, object: *const Object) -> i32;
        fn NtCreateSymbolicLinkObject(made: *mut HANDLE, access: u32, object: *const Object, to: *const Words) -> i32;
        fn NtSetInformationProcess(process: HANDLE, class: i32, value: *const c_void, length: u32) -> i32;
    }

    /// A folder of names where `\\.\pipe\` leads to the pipes a container may make: its own.
    unsafe fn own_pipes(null_at: &str) -> HANDLE {
        unsafe {
            let mut sd: PSECURITY_DESCRIPTOR = null_mut();
            ConvertStringSecurityDescriptorToSecurityDescriptorW(wide("D:(A;;GA;;;OW)(A;;GRGX;;;WD)(A;;GRGX;;;AC)").as_ptr(), 1, &mut sd, null_mut());
            let mut folder: HANDLE = null_mut();
            let object = Object { length: size_of::<Object>() as u32, root: null_mut(), name: null(), attributes: 0, security: sd, quality: null() };
            let a = NtCreateDirectoryObject(&mut folder, 0xF000F, &object);
            let (name, to) = (wide("pipe"), wide("\\Device\\NamedPipe\\LOCAL"));
            let words = |text: &Vec<u16>| Words { length: (text.len() as u16 - 1) * 2, room: text.len() as u16 * 2, at: text.as_ptr() };
            let (name_words, to_words) = (words(&name), words(&to));
            let mut link: HANDLE = null_mut();
            let object = Object { length: size_of::<Object>() as u32, root: folder, name: &name_words, attributes: 0x40, security: sd, quality: null() };
            let b = NtCreateSymbolicLinkObject(&mut link, 0xF0001, &object, &to_words);
            let open_null = null_is_open();
            eprintln!("juno-box: the null device lets containers in: {open_null}");
            if !open_null && !null_at.is_empty() {
                let _ = std::fs::write(null_at, "");
                let (name, to) = (wide("NUL"), wide(&format!("\\GLOBAL??\\{null_at}")));
                let (name_words, to_words) = (words(&name), words(&to));
                let object = Object { length: size_of::<Object>() as u32, root: folder, name: &name_words, attributes: 0x40, security: sd, quality: null() };
                let mut link: HANDLE = null_mut();
                eprintln!("juno-box: null link {:#x}", NtCreateSymbolicLinkObject(&mut link, 0xF0001, &object, &to_words));
            }
            if a < 0 || b < 0 {
                eprintln!("juno-box: own pipes {a:#x} {b:#x}");
            }
            folder
        }
    }
    unsafe fn null_is_open() -> bool {
        unsafe {
            let file = CreateFileW(wide("NUL").as_ptr(), READ_CONTROL, 7, null(), OPEN_EXISTING, 0, null_mut());
            let mut sd: PSECURITY_DESCRIPTOR = null_mut();
            let mut dacl: *mut ACL = null_mut();
            let said = GetSecurityInfo(file, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), &mut dacl, null_mut(), &mut sd);
            let mut text: *mut u16 = null_mut();
            ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, 1, DACL_SECURITY_INFORMATION, &mut text, null_mut());
            let mut end = 0;
            while !text.is_null() && *text.add(end) != 0 { end += 1; }
            let words = if text.is_null() { String::new() } else { String::from_utf16_lossy(std::slice::from_raw_parts(text, end)) };
            eprintln!("juno-box: null {said}: {words}");
            words.contains(";AC)")
        }
    }
    unsafe fn give(process: HANDLE, folder: HANDLE) -> i32 {
        unsafe { NtSetInformationProcess(process, 23, &folder as *const _ as _, size_of::<HANDLE>() as u32) }
    }

    /// Takes `path` out of what it inherits, less `sid`'s part, and gives `sid` `rights` of it (0: none).
    unsafe fn alone(path: &str, sid: PSID, rights: u32) -> u32 {
        let name = wide(path);
        unsafe {
            let (mut old, mut held): (*mut ACL, PSECURITY_DESCRIPTOR) = (null_mut(), null_mut());
            let said = GetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), &mut old, null_mut(), &mut held);
            if said != 0 {
                return said;
            }
            let room = (*old).AclSize as usize + 256;
            let mut bytes = vec![0u32; room / 4 + 1];
            let new = bytes.as_mut_ptr() as *mut ACL;
            InitializeAcl(new, room as u32, ACL_REVISION);
            for index in 0..(*old).AceCount as u32 {
                let mut ace: *mut c_void = null_mut();
                GetAce(old, index, &mut ace);
                let head = &mut *(ace as *mut ACCESS_ALLOWED_ACE);
                if head.Header.AceType <= 1 && EqualSid(&mut head.SidStart as *mut u32 as PSID, sid) != 0 {
                    continue;
                }
                head.Header.AceFlags &= !(INHERITED_ACE as u8);
                AddAce(new, ACL_REVISION, u32::MAX, ace, head.Header.AceSize as u32);
            }
            if rights != 0 {
                AddAccessAllowedAceEx(new, ACL_REVISION, SUB_CONTAINERS_AND_OBJECTS_INHERIT, rights, sid);
            }
            let said = SetNamedSecurityInfoW(name.as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, null_mut(), null_mut(), new, null());
            LocalFree(held as _);
            said
        }
    }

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

    pub fn run() -> i32 {
        let mut args: Vec<String> = std::env::args().skip(1).collect();
        let undo = args.first().is_some_and(|word| word == "--undo");
        if undo {
            args.remove(0);
        }
        let text = std::fs::read_to_string(&args[0]).expect("the request");
        let all = |key: &str| -> Vec<String> { text.lines().filter_map(|line| line.strip_prefix(key).and_then(|rest| rest.strip_prefix(' ')).map(String::from)).collect() };
        let one = |key: &str| all(key).pop().unwrap_or_default();
        let name = wide(&one("name"));
        unsafe {
            let mut sid: PSID = null_mut();
            let made = CreateAppContainerProfile(name.as_ptr(), name.as_ptr(), name.as_ptr(), null(), 0, &mut sid);
            if made < 0 {
                let known = DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid);
                if known < 0 {
                    fail("no container", made as u32);
                }
            }
            let started = Instant::now();
            let change = FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | DELETE;
            let look = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
            for (key, mode, rights) in [("write", GRANT_ACCESS, change), ("read", GRANT_ACCESS, look), ("look", GRANT_ACCESS, FILE_READ_ATTRIBUTES | FILE_TRAVERSE | FILE_LIST_DIRECTORY | SYNCHRONIZE)]  {
                for path in all(key) {
                    let at = Instant::now();
                    let said = set(&path, sid, if undo { REVOKE_ACCESS } else { mode }, rights, key != "look");
                    eprintln!("  {key} {path}: {said} in {} ms", at.elapsed().as_millis());
                }
            }
            for (key, rights) in [("keep", look), ("refuse", 0)] {
                for path in all(key) {
                    let said = if undo { 0 } else { alone(&path, sid, rights) };
                    if said != 0 {
                        eprintln!("juno-box: {key} {path}: {said}");
                    }
                }
            }
            eprintln!("  rights in {} ms", started.elapsed().as_millis());
            if undo {
                return DeleteAppContainerProfile(name.as_ptr());
            }

            let job = CreateJobObjectW(null(), null());
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as _, size_of_val(&limits) as u32);

            let port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, null_mut(), 0, 1);
            let tell = JOBOBJECT_ASSOCIATE_COMPLETION_PORT { CompletionKey: null_mut(), CompletionPort: port };
            SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, &tell as *const _ as _, size_of_val(&tell) as u32);
            let pipes = own_pipes(&one("null"));

            let mut held: Vec<SID_AND_ATTRIBUTES> = vec![];
            for each in all("capability") {
                let (mut groups, mut many, mut sids, mut count): (*mut PSID, u32, *mut PSID, u32) = (null_mut(), 0, null_mut(), 0);
                let said = DeriveCapabilitySidsFromName(wide(&each).as_ptr(), &mut groups, &mut many, &mut sids, &mut count);
                eprintln!("  capability {each}: {said} {count}");
                for index in 0..count as usize {
                    let mut text: *mut u16 = null_mut();
                    ConvertSidToStringSidW(*sids.add(index), &mut text);
                    let mut end = 0;
                    while *text.add(end) != 0 { end += 1; }
                    eprintln!("    {}", String::from_utf16_lossy(std::slice::from_raw_parts(text, end)));
                    held.push(SID_AND_ATTRIBUTES { Sid: *sids.add(index), Attributes: 4 });
                }
            }
            let capabilities = SECURITY_CAPABILITIES { AppContainerSid: sid, Capabilities: if held.is_empty() { null_mut() } else { held.as_mut_ptr() }, CapabilityCount: held.len() as u32, Reserved: 0 };
            let mut handles: Vec<HANDLE> = vec![];
            let mut start: STARTUPINFOEXW = std::mem::zeroed();
            start.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            for (which, to) in [(STD_INPUT_HANDLE, 0), (STD_OUTPUT_HANDLE, 1), (STD_ERROR_HANDLE, 2)] {
                let handle = GetStdHandle(which);
                SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
                if !handles.contains(&handle) {
                    handles.push(handle);
                }
                match to {
                    0 => start.StartupInfo.hStdInput = handle,
                    1 => start.StartupInfo.hStdOutput = handle,
                    _ => start.StartupInfo.hStdError = handle,
                }
            }
            let mut size = 0usize;
            InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut size);
            let mut room = vec![0u8; size];
            let list = room.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
            InitializeProcThreadAttributeList(list, 3, 0, &mut size);
            for (what, value, length) in [
                (PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities as *const _ as *const c_void, size_of_val(&capabilities)),
                (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_ptr() as *const c_void, handles.len() * size_of::<HANDLE>()),
                (PROC_THREAD_ATTRIBUTE_JOB_LIST, &job as *const _ as *const c_void, size_of::<HANDLE>()),
            ] {
                if UpdateProcThreadAttribute(list, 0, what as usize, value, length, null_mut(), null()) == 0 {
                    fail("an attribute", GetLastError());
                }
            }
            start.lpAttributeList = list;
            let mut line = wide(&all("word").iter().map(|word| quoted(word)).collect::<Vec<_>>().join(" "));
            let mut block: Vec<u16> = vec![];
            let mut names = all("env");
            names.sort_by_key(|each| each.to_uppercase());
            for each in names {
                block.extend(wide(&each));
            }
            block.push(0);
            let cwd = wide(&one("cwd"));
            let mut process: PROCESS_INFORMATION = std::mem::zeroed();
            if CreateProcessW(null(), line.as_mut_ptr(), null(), null(), 1, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED, block.as_ptr() as _, cwd.as_ptr(), &start.StartupInfo, &mut process) == 0 {
                fail("the program did not start", GetLastError());
            }
            eprintln!("juno-box: pipes {:#x}", give(process.hProcess, pipes));
            let (port, pipes) = (port as usize, pipes as usize);
            std::thread::spawn(move || loop {
                let (mut what, mut key, mut which) = (0u32, 0usize, null_mut());
                if GetQueuedCompletionStatus(port as HANDLE, &mut what, &mut key, &mut which, INFINITE) == 0 {
                    return;
                }
                // JOB_OBJECT_MSG_NEW_PROCESS
                if what != 6 {
                    continue;
                }
                let one = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_INFORMATION, 0, which as usize as u32);
                if one.is_null() {
                    eprintln!("juno-box: open {}: {}", which as usize, GetLastError());
                    continue;
                }
                let said = give(one, pipes as HANDLE);
                if said < 0 {
                    eprintln!("juno-box: give {}: {said:#x}", which as usize);
                }
                CloseHandle(one);
            });
            ResumeThread(process.hThread);
            WaitForSingleObject(process.hProcess, INFINITE);
            let mut code = 0u32;
            GetExitCodeProcess(process.hProcess, &mut code);
            code as i32
        }
    }
}

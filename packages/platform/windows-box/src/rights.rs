//! The rights a container is given on the person's files, and their way back.

use crate::{Asked, Given, Said};
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    os::windows::{ffi::OsStrExt, io::AsRawHandle},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Security::{Authorization::*, Isolation::*, *},
    Storage::FileSystem::*,
    System::{
        SystemServices::{ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE},
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

pub fn wide(text: &str) -> Vec<u16> {
    std::ffi::OsStr::new(text).encode_wide().chain([0]).collect()
}

/// The text at `at`, which ends with a zero.
unsafe fn text(at: *const u16) -> String {
    let mut end = 0;
    unsafe {
        while !at.is_null() && *at.add(end) != 0 {
            end += 1;
        }
        if at.is_null() { String::new() } else { String::from_utf16_lossy(std::slice::from_raw_parts(at, end)) }
    }
}

const CHANGE: u32 = FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | DELETE;
const LOOK: u32 = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
/// Every container for apps: what the system's own files say of them.
const ALL: &str = "S-1-15-2-1";

/// The container's own number, made with its place in the person's profile where it is new.
pub fn container(name: &str) -> Said<PSID> {
    let named = wide(name);
    let mut sid: PSID = null_mut();
    unsafe {
        let made = CreateAppContainerProfile(named.as_ptr(), named.as_ptr(), named.as_ptr(), null(), 0, &mut sid);
        if made < 0 && DeriveAppContainerSidFromAppContainerName(named.as_ptr(), &mut sid) < 0 {
            return Err(format!("Windows made no container for an app ({made:#x})"));
        }
    }
    Ok(sid)
}

/// What a file or folder says of who may use it.
struct Rules {
    held: PSECURITY_DESCRIPTOR,
    list: *mut ACL,
}
impl Drop for Rules {
    fn drop(&mut self) {
        unsafe { LocalFree(self.held as _) };
    }
}
impl Rules {
    fn of(path: &str) -> Said<Rules> {
        let mut rules = Rules { held: null_mut(), list: null_mut() };
        let said = unsafe { GetNamedSecurityInfoW(wide(path).as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), &mut rules.list, null_mut(), &mut rules.held) };
        match said {
            0 if rules.list.is_null() => Err(format!("{path} is open to everybody: the disk it lies on keeps no rights")),
            0 => Ok(rules),
            other => Err(format!("Windows does not say who may use {path} ({other})")),
        }
    }
    fn from(written: &str) -> Said<Rules> {
        let mut rules = Rules { held: null_mut(), list: null_mut() };
        let (mut there, mut usual) = (0, 0);
        unsafe {
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(written).as_ptr(), SDDL_REVISION_1, &mut rules.held, null_mut()) == 0 || GetSecurityDescriptorDacl(rules.held, &mut there, &mut rules.list, &mut usual) == 0 {
                return Err(format!("the ledger holds rules nobody can read ({})", GetLastError()));
            }
        }
        Ok(rules)
    }
    fn written(&self) -> Said<String> {
        let mut at: *mut u16 = null_mut();
        unsafe {
            if ConvertSecurityDescriptorToStringSecurityDescriptorW(self.held, SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &mut at, null_mut()) == 0 {
                return Err(format!("rules could not be written down ({})", GetLastError()));
            }
            let said = text(at);
            LocalFree(at as _);
            Ok(said)
        }
    }
    /// Whether it takes nothing from the folder it lies in.
    fn alone(&self) -> bool {
        let (mut control, mut revision) = (0u16, 0u32);
        unsafe { GetSecurityDescriptorControl(self.held, &mut control, &mut revision) != 0 && control & SE_DACL_PROTECTED != 0 }
    }
    fn entries(&self) -> Vec<&mut ACCESS_ALLOWED_ACE> {
        let many = if self.list.is_null() { 0 } else { u32::from(unsafe { (*self.list).AceCount }) };
        (0..many)
            .filter_map(|index| {
                let mut at: *mut c_void = null_mut();
                unsafe { (GetAce(self.list, index, &mut at) != 0).then(|| &mut *(at as *mut ACCESS_ALLOWED_ACE)) }
            })
            .collect()
    }
    /// The rights `sid` is given by entries of its own here; `inherited`: also by those of a folder above.
    fn gives(&self, sid: PSID, inherited: bool) -> u32 {
        self.entries().iter().filter(|each| u32::from(each.Header.AceType) == ACCESS_ALLOWED_ACE_TYPE && (inherited || u32::from(each.Header.AceFlags) & INHERITED_ACE == 0) && of(each, sid)).fold(0, |all, each| all | each.Mask)
    }
}

/// Whether an entry is about `sid`. Only the two plain kinds carry it where this looks.
fn of(entry: &ACCESS_ALLOWED_ACE, sid: PSID) -> bool {
    u32::from(entry.Header.AceType) <= ACCESS_DENIED_ACE_TYPE && unsafe { EqualSid(&entry.SidStart as *const u32 as PSID, sid) != 0 }
}

/// Holds what lies at `path` in its place, and says it is that and no link: while it is open nobody can put something else
/// there, nor rename a folder above it. None: the person may not read it, or it is not there.
fn in_place(path: &str) -> Said<Option<File>> {
    unsafe {
        let handle = CreateFileW(wide(path).as_ptr(), FILE_GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, null_mut());
        if handle == INVALID_HANDLE_VALUE {
            return match GetLastError() {
                ERROR_ACCESS_DENIED | ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(None),
                other => Err(format!("{path} could not be held in its place ({other})")),
            };
        }
        let file: File = std::os::windows::io::FromRawHandle::from_raw_handle(handle as _);
        let mut facts: FILE_ATTRIBUTE_TAG_INFO = std::mem::zeroed();
        if GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &mut facts as *mut _ as _, size_of_val(&facts) as u32) == 0 {
            return Err(format!("Windows does not say what lies at {path} ({})", GetLastError()));
        }
        // Bit 29 of the kind: it stands for another name. A file kept in a cloud has a kind too, and is no link.
        let link = facts.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && facts.ReparseTag & 0x2000_0000 != 0;
        let mut room = vec![0u16; 32_768];
        let length = GetFinalPathNameByHandleW(handle, room.as_mut_ptr(), room.len() as u32, VOLUME_NAME_DOS) as usize;
        let real = String::from_utf16_lossy(&room[..length.min(room.len())]);
        if link || length == 0 || real.trim_start_matches(r"\\?\").trim_end_matches('\\').to_lowercase() != path.trim_end_matches('\\').to_lowercase() {
            return Err(format!("{path} is reached through a link, so JUNO cannot say what a program would get there"));
        }
        Ok(Some(file))
    }
}

fn set(path: &str, how: u32, list: *const ACL) -> Said<()> {
    match unsafe { SetNamedSecurityInfoW(wide(path).as_ptr(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | how, null_mut(), null_mut(), list, null()) } {
        0 => Ok(()),
        ERROR_ACCESS_DENIED => Err(format!("Windows lets you change no rights on {path}: it belongs to another account")),
        other => Err(format!("the rights on {path} could not be changed ({other})")),
    }
}

/// Adds or takes away `sid`'s entry on `path`, which everything below it inherits.
fn entry(path: &str, sid: PSID, mode: ACCESS_MODE, rights: u32) -> Said<()> {
    let old = Rules::of(path)?;
    let entry = EXPLICIT_ACCESS_W {
        grfAccessPermissions: rights,
        grfAccessMode: mode,
        grfInheritance: SUB_CONTAINERS_AND_OBJECTS_INHERIT,
        Trustee: TRUSTEE_W { pMultipleTrustee: null_mut(), MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE, TrusteeForm: TRUSTEE_IS_SID, TrusteeType: TRUSTEE_IS_UNKNOWN, ptstrName: sid as *mut u16 },
    };
    let mut new: *mut ACL = null_mut();
    let said = unsafe { SetEntriesInAclW(1, &entry, old.list, &mut new) };
    if said != 0 {
        return Err(format!("the rights on {path} could not be written ({said})"));
    }
    let done = set(path, 0, new);
    unsafe { LocalFree(new as _) };
    done
}

/// A list of its own for `path`: the entries of `rules` that `keeps` wants, as its own, and `rights` for `sid`.
fn listed(rules: &Rules, keeps: impl Fn(&ACCESS_ALLOWED_ACE) -> bool, sid: PSID, rights: u32) -> Said<Vec<u32>> {
    let entries: Vec<_> = rules.entries().into_iter().filter(|each| keeps(each)).collect();
    let room = size_of::<ACL>() + entries.iter().map(|each| usize::from(each.Header.AceSize)).sum::<usize>() + 128;
    let mut bytes = vec![0u32; room.div_ceil(4)];
    let list = bytes.as_mut_ptr() as *mut ACL;
    unsafe {
        let mut good = InitializeAcl(list, (bytes.len() * 4) as u32, ACL_REVISION_DS) != 0;
        for each in entries {
            let flags = each.Header.AceFlags;
            each.Header.AceFlags &= !(INHERITED_ACE as u8);
            good &= AddAce(list, ACL_REVISION_DS, u32::MAX, each as *const _ as _, u32::from(each.Header.AceSize)) != 0;
            each.Header.AceFlags = flags;
        }
        if rights != 0 {
            good &= AddAccessAllowedAceEx(list, ACL_REVISION_DS, SUB_CONTAINERS_AND_OBJECTS_INHERIT, rights, sid) != 0;
        }
        if good { Ok(bytes) } else { Err(format!("a list of rights could not be made ({})", GetLastError())) }
    }
}

/// The ledger, held for this program alone while it is open.
struct Ledger {
    file: File,
    lines: Vec<Given>,
}
impl Ledger {
    fn open(path: &str) -> Said<Ledger> {
        let words = |error: std::io::Error| format!("the ledger {path} could not be used: {error}");
        let mut file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path).map_err(words)?;
        file.lock().map_err(words)?;
        let mut all = String::new();
        file.read_to_string(&mut all).map_err(words)?;
        // A line cut off in the middle was never followed by the change it tells of.
        let lines = all.lines().filter_map(|line| serde_json::from_str(line).ok()).collect();
        if !all.is_empty() && !all.ends_with('\n') {
            file.write_all(b"\n").map_err(words)?;
        }
        Ok(Ledger { file, lines })
    }
    /// Written down, and on the disk, before it is done.
    fn add(&mut self, path: &str, was: Option<String>) -> Said<()> {
        if self.lines.iter().any(|each| each.path.eq_ignore_ascii_case(path) && each.was.is_some() == was.is_some()) {
            return Ok(());
        }
        let line = Given { path: path.into(), was };
        let words = serde_json::to_string(&line).map_err(|error| error.to_string())? + "\n";
        self.file.write_all(words.as_bytes()).and_then(|()| self.file.sync_data()).map_err(|error| format!("the ledger could not be written: {error}"))?;
        self.lines.push(line);
        Ok(())
    }
}

/// Puts away, for this program alone, what lets an administrator's program open every file as a backup would: some shells
/// hand it on to all they start, and then Windows would call every file on the computer the person's to change.
pub fn as_anybody() -> Said<()> {
    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES, &mut token) == 0 {
            return Err(format!("Windows does not say what this program may do ({})", GetLastError()));
        }
        let mut done = true;
        for name in ["SeRestorePrivilege", "SeBackupPrivilege"] {
            let mut one = TOKEN_PRIVILEGES { PrivilegeCount: 1, Privileges: [LUID_AND_ATTRIBUTES { Luid: LUID { LowPart: 0, HighPart: 0 }, Attributes: 0 }] };
            // Who does not have it at all has nothing to put away; that is no failure.
            done &= LookupPrivilegeValueW(null(), wide(name).as_ptr(), &mut one.Privileges[0].Luid) != 0 && AdjustTokenPrivileges(token, 0, &one, 0, null_mut(), null_mut()) != 0;
        }
        let why = GetLastError();
        CloseHandle(token);
        if done { Ok(()) } else { Err(format!("Windows does not let this program give up its rights over every file ({why})")) }
    }
}

/// Whether the person may give a container rights on `path`: the disk keeps rights, and these are theirs to change. As
/// `give`, it passes over what is not there, or what the person may not read.
pub fn may(path: &str) -> Said<()> {
    let Some(_held) = in_place(path)? else { return Ok(()) };
    Rules::of(path)?;
    unsafe {
        let handle = CreateFileW(wide(path).as_ptr(), READ_CONTROL | WRITE_DAC, FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, null_mut());
        if handle == INVALID_HANDLE_VALUE {
            return Err(format!("Windows lets you change no rights on {path} ({})", GetLastError()));
        }
        CloseHandle(handle);
    }
    Ok(())
}

/// Gives the container what the request names, and nothing it has already.
pub fn give(asked: &Asked, sid: PSID) -> Said<()> {
    let mut ledger = Ledger::open(&asked.ledger)?;
    let mut everybody: PSID = null_mut();
    unsafe { ConvertStringSidToSidW(wide(ALL).as_ptr(), &mut everybody) };
    for (paths, rights) in [(&asked.write, CHANGE), (&asked.read, LOOK)] {
        for path in paths {
            let Some(_held) = in_place(path)? else { return Err(format!("{path} is not there, or you may not read it")) };
            let rules = Rules::of(path)?;
            if rules.gives(sid, false) & rights == rights || (rights == LOOK && (rules.gives(everybody, true) | rules.gives(sid, true)) & LOOK == LOOK) {
                continue;
            }
            ledger.add(path, None)?;
            entry(path, sid, GRANT_ACCESS, rights)?;
        }
    }
    for (paths, rights) in [(&asked.keep, LOOK), (&asked.refuse, 0)] {
        for path in paths {
            // What the person may not read, a container of theirs may not either; and nothing is held where nothing lies.
            let Some(_held) = in_place(path)? else { continue };
            let rules = Rules::of(path)?;
            if rules.alone() && rules.gives(sid, true) == rights && rules.gives(everybody, true) == 0 {
                continue;
            }
            ledger.add(path, Some(rules.written()?))?;
            let list = listed(&rules, |each| !of(each, sid) && !of(each, everybody), sid, rights)?;
            set(path, PROTECTED_DACL_SECURITY_INFORMATION, list.as_ptr() as _)?;
        }
    }
    Ok(())
}

/// Takes every right of a ledger back; what cannot be now stays in it for the next time.
pub fn undo(path: &str) -> Said<()> {
    let name = std::path::Path::new(path).file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    let sid = container(&name)?;
    let mut ledger = Ledger::open(path)?;
    let mut left: Vec<String> = vec![];
    let mut stays: Vec<Given> = vec![];
    // Files first, while the folder's own entry is still there to be taken from all of them at once.
    let (alone, open): (Vec<Given>, Vec<Given>) = ledger.lines.drain(..).partition(|each| each.was.is_some());
    for each in alone.into_iter().chain(open) {
        if let Err(why) = back(&each, sid) {
            left.push(why);
            stays.push(each);
        }
    }
    if left.is_empty() {
        drop(ledger);
        unsafe { DeleteAppContainerProfile(wide(&name).as_ptr()) };
        return std::fs::remove_file(path).map_err(|error| error.to_string());
    }
    let words: String = stays.iter().filter_map(|each| serde_json::to_string(each).ok()).map(|line| line + "\n").collect();
    ledger.file.set_len(0).and_then(|()| ledger.file.seek(SeekFrom::Start(0))).and_then(|_| ledger.file.write_all(words.as_bytes())).map_err(|error| error.to_string())?;
    Err(left.join("; "))
}

fn back(given: &Given, sid: PSID) -> Said<()> {
    let path = &given.path;
    // Gone, or another thing now: then nothing of ours is there.
    let Ok(Some(_held)) = in_place(path) else { return Ok(()) };
    let Some(was) = &given.was else { return entry(path, sid, REVOKE_ACCESS, 0) };
    let before = Rules::from(was)?;
    if before.alone() {
        let list = listed(&before, |each| !of(each, sid), sid, 0)?;
        return set(path, PROTECTED_DACL_SECURITY_INFORMATION, list.as_ptr() as _);
    }
    let list = listed(&before, |each| u32::from(each.Header.AceFlags) & INHERITED_ACE == 0 && !of(each, sid), sid, 0)?;
    set(path, UNPROTECTED_DACL_SECURITY_INFORMATION, list.as_ptr() as _)
}

/// Whether Windows' own empty device lets containers in: older ones do not.
pub fn nothing_is_open() -> bool {
    let Ok(file) = OpenOptions::new().read(true).open(r"\\.\NUL") else { return false };
    let mut rules = Rules { held: null_mut(), list: null_mut() };
    let mut everybody: PSID = null_mut();
    unsafe {
        ConvertStringSidToSidW(wide(ALL).as_ptr(), &mut everybody);
        GetSecurityInfo(file.as_raw_handle() as _, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), &mut rules.list, null_mut(), &mut rules.held) == 0 && rules.gives(everybody, true) != 0
    }
}

#![windows_subsystem = "windows"]

// YaMusic Hotkeys Helper — dual-mode Win32 Native Messaging host & self-installer (MIT License)

use std::collections::{HashMap, HashSet, VecDeque};
use std::env;
use std::fs;
use std::io::{self, Read, Stdout, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;

const HOST_VERSION: &str = "1.0.0-rust";
const HOST_NAME: &str = "yamusic_hotkeys_helper";
const EXTENSION_ID: &str = "{9bface30-ac80-4543-9636-9a25872ca9cc}";
const INSTALL_DIR_NAME: &str = "YaMusicHotkeys";
const INSTALL_EXE_NAME: &str = "yamusic-hotkeys-helper.exe";
const REG_SUBKEY: &str = "SOFTWARE\\Mozilla\\NativeMessagingHosts\\yamusic_hotkeys_helper";

const MAX_MESSAGE_BYTES: usize = 1024 * 1024;
const KEEP_ALIVE_MS: u32 = 20_000;

const WM_QUIT: u32 = 0x0012;
const WM_TIMER: u32 = 0x0113;
const WM_HOTKEY: u32 = 0x0312;
const WM_APP_CMD: u32 = 0x8001;
const PM_NOREMOVE: u32 = 0x0000;

const MOD_ALT: u32 = 0x0001;
const MOD_CONTROL: u32 = 0x0002;
const MOD_SHIFT: u32 = 0x0004;
const MOD_WIN: u32 = 0x0008;
const MOD_NOREPEAT: u32 = 0x4000;

const ERROR_HOTKEY_ALREADY_REGISTERED: u32 = 1409;

const STD_INPUT_HANDLE: u32 = 0xFFFF_FFF6; // (DWORD)-10
const FILE_TYPE_PIPE: u32 = 0x0003;

const HKEY_CURRENT_USER: usize = 0x8000_0001;
const KEY_READ: u32 = 0x0002_0019;
const KEY_WRITE: u32 = 0x0002_0006;
const REG_SZ: u32 = 1;

const MB_OK: u32 = 0x0000_0000;
const MB_YESNOCANCEL: u32 = 0x0000_0003;
const MB_ICONERROR: u32 = 0x0000_0010;
const MB_ICONQUESTION: u32 = 0x0000_0020;
const MB_ICONINFORMATION: u32 = 0x0000_0040;
const IDYES: i32 = 6;
const IDNO: i32 = 7;

#[repr(C)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
struct MSG {
    hwnd: usize,
    message: u32,
    w_param: usize,
    l_param: isize,
    time: u32,
    pt: POINT,
}

#[link(name = "user32")]
extern "system" {
    fn RegisterHotKey(h_wnd: usize, id: i32, fs_modifiers: u32, vk: u32) -> i32;
    fn UnregisterHotKey(h_wnd: usize, id: i32) -> i32;
    fn GetMessageW(lp_msg: *mut MSG, h_wnd: usize, w_min: u32, w_max: u32) -> i32;
    fn PeekMessageW(lp_msg: *mut MSG, h_wnd: usize, w_min: u32, w_max: u32, w_remove: u32) -> i32;
    fn PostThreadMessageW(id_thread: u32, msg: u32, w_param: usize, l_param: isize) -> i32;
    fn SetTimer(h_wnd: usize, n_id_event: usize, u_elapse: u32, lp_timer_func: usize) -> usize;
    fn KillTimer(h_wnd: usize, u_id_event: usize) -> i32;
    fn MessageBoxW(h_wnd: usize, lp_text: *const u16, lp_caption: *const u16, u_type: u32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
    fn GetLastError() -> u32;
    fn GetStdHandle(n_std_handle: u32) -> usize;
    fn GetFileType(h_file: usize) -> u32;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegOpenKeyExW(
        h_key: usize,
        lp_sub_key: *const u16,
        ul_options: u32,
        sam_desired: u32,
        phk_result: *mut usize,
    ) -> i32;
    fn RegCreateKeyExW(
        h_key: usize,
        lp_sub_key: *const u16,
        reserved: u32,
        lp_class: *const u16,
        dw_options: u32,
        sam_desired: u32,
        lp_sec_attr: usize,
        phk_result: *mut usize,
        lpdw_disposition: *mut u32,
    ) -> i32;
    fn RegSetValueExW(
        h_key: usize,
        lp_value_name: *const u16,
        reserved: u32,
        dw_type: u32,
        lp_data: *const u8,
        cb_data: u32,
    ) -> i32;
    fn RegDeleteKeyW(h_key: usize, lp_sub_key: *const u16) -> i32;
    fn RegCloseKey(h_key: usize) -> i32;
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn msgbox(title: &str, text: &str, flags: u32) -> i32 {
    let t = to_wide(title);
    let m = to_wide(text);
    unsafe { MessageBoxW(0, m.as_ptr(), t.as_ptr(), flags) }
}

fn is_stdin_pipe() -> bool {
    unsafe {
        let h = GetStdHandle(STD_INPUT_HANDLE);
        if h == 0 || h == usize::MAX {
            return false;
        }
        GetFileType(h) == FILE_TYPE_PIPE
    }
}

// ---------------------------------------------------------------------------
// Self-installer & uninstaller (HKCU + %LOCALAPPDATA%\YaMusicHotkeys)
// ---------------------------------------------------------------------------

fn install_paths() -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let base = env::var_os("LOCALAPPDATA")
        .ok_or_else(|| "Не найдена переменная LOCALAPPDATA.".to_string())?;
    let dir = PathBuf::from(base).join(INSTALL_DIR_NAME);
    let exe = dir.join(INSTALL_EXE_NAME);
    let manifest = dir.join(format!("{HOST_NAME}.json"));
    Ok((dir, exe, manifest))
}

fn is_registered() -> bool {
    let sub = to_wide(REG_SUBKEY);
    let mut hkey: usize = 0;
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, sub.as_ptr(), 0, KEY_READ, &mut hkey) };
    if status == 0 {
        unsafe { RegCloseKey(hkey); }
        true
    } else {
        false
    }
}

fn do_install() -> Result<PathBuf, String> {
    let (dir, target_exe, manifest_path) = install_paths()?;
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать папку {}: {e}", dir.display()))?;

    let current_exe = env::current_exe().map_err(|e| format!("Не удалось определить путь exe: {e}"))?;
    let same_file = fs::canonicalize(&current_exe)
        .ok()
        .zip(fs::canonicalize(&target_exe).ok())
        .map(|(a, b)| a == b)
        .unwrap_or(false);

    if !same_file {
        fs::copy(&current_exe, &target_exe)
            .map_err(|e| format!("Не удалось скопировать файл в {} (возможно, он запущен — закройте Firefox и повторите): {e}", target_exe.display()))?;
    }

    let manifest_json = format!(
        "{{\n  \"name\": {},\n  \"description\": \"Global hotkeys helper for YaMusic Hotkeys (Firefox)\",\n  \"path\": {},\n  \"type\": \"stdio\",\n  \"allowed_extensions\": [{}]\n}}\n",
        json_escape(HOST_NAME),
        json_escape(&target_exe.to_string_lossy()),
        json_escape(EXTENSION_ID)
    );
    fs::write(&manifest_path, manifest_json.as_bytes())
        .map_err(|e| format!("Не удалось записать манифест {}: {e}", manifest_path.display()))?;

    let sub = to_wide(REG_SUBKEY);
    let mut hkey: usize = 0;
    let mut disp: u32 = 0;
    let rc = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            sub.as_ptr(),
            0,
            std::ptr::null(),
            0,
            KEY_WRITE,
            0,
            &mut hkey,
            &mut disp,
        )
    };
    if rc != 0 {
        return Err(format!("Ошибка записи в реестр HKCU (код {rc})."));
    }

    let val_wide = to_wide(&manifest_path.to_string_lossy());
    let byte_len = (val_wide.len() * 2) as u32;
    let set_rc = unsafe {
        RegSetValueExW(
            hkey,
            std::ptr::null(),
            0,
            REG_SZ,
            val_wide.as_ptr() as *const u8,
            byte_len,
        )
    };
    unsafe { RegCloseKey(hkey); }
    if set_rc != 0 {
        return Err(format!("Ошибка установки значения в реестре (код {set_rc})."));
    }

    Ok(dir)
}

fn do_uninstall() -> Result<(), String> {
    let sub = to_wide(REG_SUBKEY);
    unsafe {
        RegDeleteKeyW(HKEY_CURRENT_USER, sub.as_ptr());
    }
    if let Ok((dir, target_exe, manifest_path)) = install_paths() {
        let _ = fs::remove_file(&manifest_path);
        let current_exe = env::current_exe().ok();
        let same_file = current_exe
            .as_ref()
            .and_then(|c| fs::canonicalize(c).ok())
            .zip(fs::canonicalize(&target_exe).ok())
            .map(|(a, b)| a == b)
            .unwrap_or(false);
        if !same_file {
            let _ = fs::remove_file(&target_exe);
            let _ = fs::remove_dir(&dir);
        }
    }
    Ok(())
}

fn run_interactive_setup() {
    let title = "YaMusic Hotkeys Helper";
    if is_registered() {
        let dir_hint = install_paths()
            .map(|(d, _, _)| d.to_string_lossy().into_owned())
            .unwrap_or_else(|_| "%LOCALAPPDATA%\\YaMusicHotkeys".to_string());
        let ans = msgbox(
            title,
            &format!(
                "YaMusic Hotkeys Helper уже установлен в:\n{dir_hint}\n\nВыберите действие:\n• Да — переустановить / обновить\n• Нет — удалить helper из системы\n• Отмена — закрыть"
            ),
            MB_YESNOCANCEL | MB_ICONQUESTION,
        );
        if ans == IDYES {
            match do_install() {
                Ok(dir) => {
                    msgbox(
                        title,
                        &format!(
                            "Helper обновлён!\n\nПапка установки: {}\n\nОткройте YaMusic Hotkeys в Firefox → вкладка «Клавиши» → «Проверить».",
                            dir.display()
                        ),
                        MB_OK | MB_ICONINFORMATION,
                    );
                }
                Err(e) => {
                    msgbox(title, &e, MB_OK | MB_ICONERROR);
                }
            }
        } else if ans == IDNO {
            let _ = do_uninstall();
            msgbox(
                title,
                "YaMusic Hotkeys Helper удалён из Firefox.",
                MB_OK | MB_ICONINFORMATION,
            );
        }
    } else {
        match do_install() {
            Ok(dir) => {
                msgbox(
                    title,
                    &format!(
                        "Глобальные клавиши YaMusic Hotkeys успешно установлены!\n\nПапка установки: {}\n\nДальше откройте расширение YaMusic Hotkeys в Firefox → вкладка «Клавиши» → включите «Глобально (в играх)».\n\nСкачанный файл установщика можно закрыть и удалить.",
                        dir.display()
                    ),
                    MB_OK | MB_ICONINFORMATION,
                );
            }
            Err(e) => {
                msgbox(title, &e, MB_OK | MB_ICONERROR);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Minimal zero-dependency JSON parser & serializer
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
enum JsonVal {
    Null,
    Bool(bool),
    Num,
    Str(String),
    Arr(Vec<JsonVal>),
    Obj(Vec<(String, JsonVal)>),
}

impl JsonVal {
    fn get(&self, key: &str) -> Option<&JsonVal> {
        if let JsonVal::Obj(entries) = self {
            for (k, v) in entries {
                if k == key {
                    return Some(v);
                }
            }
        }
        None
    }

    fn as_str(&self) -> Option<&str> {
        if let JsonVal::Str(s) = self {
            Some(s.as_str())
        } else {
            None
        }
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self { bytes: input.as_bytes(), pos: 0 }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n') {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Option<JsonVal> {
        self.skip_ws();
        match self.peek()? {
            b'{' => self.parse_object(),
            b'[' => self.parse_array(),
            b'"' => self.parse_string().map(JsonVal::Str),
            b't' => self.expect(b"true").map(|_| JsonVal::Bool(true)),
            b'f' => self.expect(b"false").map(|_| JsonVal::Bool(false)),
            b'n' => self.expect(b"null").map(|_| JsonVal::Null),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => None,
        }
    }

    fn expect(&mut self, lit: &[u8]) -> Option<()> {
        if self.bytes.get(self.pos..self.pos + lit.len()) == Some(lit) {
            self.pos += lit.len();
            Some(())
        } else {
            None
        }
    }

    fn parse_number(&mut self) -> Option<JsonVal> {
        let start = self.pos;
        if self.peek() == Some(b'-') { self.pos += 1; }
        while matches!(self.peek(), Some(b'0'..=b'9')) { self.pos += 1; }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.pos += 1; }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) { self.pos += 1; }
            while matches!(self.peek(), Some(b'0'..=b'9')) { self.pos += 1; }
        }
        (self.pos > start).then_some(JsonVal::Num)
    }

    fn parse_hex4(&mut self) -> Option<u16> {
        if self.pos + 4 > self.bytes.len() { return None; }
        let s = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4]).ok()?;
        let v = u16::from_str_radix(s, 16).ok()?;
        self.pos += 4;
        Some(v)
    }

    fn parse_string(&mut self) -> Option<String> {
        if self.peek() != Some(b'"') { return None; }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Some(out);
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self.bytes.get(self.pos)?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0C'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&code) && self.bytes.get(self.pos..self.pos + 2) == Some(b"\\u") {
                            self.pos += 2;
                            let low = self.parse_hex4()?;
                            if (0xDC00..=0xDFFF).contains(&low) {
                                let cp = 0x10000 + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                                if let Some(ch) = char::from_u32(cp) { out.push(ch); }
                            }
                        } else if let Some(ch) = char::from_u32(code as u32) {
                            out.push(ch);
                        }
                    }
                    _ => return None,
                }
            } else {
                let rest = std::str::from_utf8(&self.bytes[self.pos..]).ok()?;
                let ch = rest.chars().next()?;
                out.push(ch);
                self.pos += ch.len_utf8();
            }
        }
        None
    }

    fn parse_array(&mut self) -> Option<JsonVal> {
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Some(JsonVal::Arr(items));
        }
        loop {
            items.push(self.parse_value()?);
            self.skip_ws();
            match self.peek()? {
                b',' => self.pos += 1,
                b']' => { self.pos += 1; return Some(JsonVal::Arr(items)); }
                _ => return None,
            }
        }
    }

    fn parse_object(&mut self) -> Option<JsonVal> {
        self.pos += 1;
        let mut entries = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Some(JsonVal::Obj(entries));
        }
        loop {
            self.skip_ws();
            let k = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') { return None; }
            self.pos += 1;
            let v = self.parse_value()?;
            entries.push((k, v));
            self.skip_ws();
            match self.peek()? {
                b',' => self.pos += 1,
                b'}' => { self.pos += 1; return Some(JsonVal::Obj(entries)); }
                _ => return None,
            }
        }
    }
}

fn parse_json(input: &str) -> Option<JsonVal> {
    JsonParser::new(input).parse_value()
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write as _;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// ---------------------------------------------------------------------------
// Key parsing & Win32 RegisterHotKey loop
// ---------------------------------------------------------------------------

fn lookup_vk(token: &str) -> Option<u32> {
    let b = token.as_bytes();
    if b.len() == 1 {
        let ch = b[0].to_ascii_uppercase();
        if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
            return Some(ch as u32);
        }
    }
    let upper = token.to_ascii_uppercase();
    if let Some(rest) = upper.strip_prefix('F') {
        if let Ok(n) = rest.parse::<u32>() {
            if (1..=24).contains(&n) {
                return Some(0x6F + n);
            }
        }
    }
    if let Some(rest) = upper.strip_prefix("NUMPAD") {
        if rest.len() == 1 && rest.as_bytes()[0].is_ascii_digit() {
            return Some(0x60 + (rest.as_bytes()[0] - b'0') as u32);
        }
        return match rest {
            "MULTIPLY" => Some(0x6A),
            "ADD" => Some(0x6B),
            "SUBTRACT" => Some(0x6D),
            "DECIMAL" => Some(0x6E),
            "DIVIDE" => Some(0x6F),
            _ => None,
        };
    }
    match upper.as_str() {
        "LEFT" | "ARROWLEFT" => Some(0x25),
        "UP" | "ARROWUP" => Some(0x26),
        "RIGHT" | "ARROWRIGHT" => Some(0x27),
        "DOWN" | "ARROWDOWN" => Some(0x28),
        "MEDIAPLAYPAUSE" => Some(0xB3),
        "MEDIANEXTTRACK" | "MEDIATRACKNEXT" => Some(0xB0),
        "MEDIAPREVTRACK" | "MEDIATRACKPREVIOUS" => Some(0xB1),
        "MEDIASTOP" => Some(0xB2),
        "VOLUMEMUTE" | "AUDIOVOLUMEMUTE" => Some(0xAD),
        "VOLUMEDOWN" | "AUDIOVOLUMEDOWN" => Some(0xAE),
        "VOLUMEUP" | "AUDIOVOLUMEUP" => Some(0xAF),
        "SPACE" => Some(0x20),
        "ENTER" => Some(0x0D),
        "TAB" => Some(0x09),
        "BACKSPACE" => Some(0x08),
        "INSERT" => Some(0x2D),
        "DELETE" => Some(0x2E),
        "HOME" => Some(0x24),
        "END" => Some(0x23),
        "PAGEUP" => Some(0x21),
        "PAGEDOWN" => Some(0x22),
        "PAUSE" => Some(0x13),
        "SCROLLLOCK" => Some(0x91),
        "PRINTSCREEN" => Some(0x2C),
        "COMMA" => Some(0xBC),
        "PERIOD" => Some(0xBE),
        "SLASH" => Some(0xBF),
        "SEMICOLON" => Some(0xBA),
        "QUOTE" => Some(0xDE),
        "BRACKETLEFT" => Some(0xDB),
        "BRACKETRIGHT" => Some(0xDD),
        "BACKSLASH" => Some(0xDC),
        "MINUS" => Some(0xBD),
        "EQUAL" => Some(0xBB),
        "BACKQUOTE" => Some(0xC0),
        _ => None,
    }
}

fn parse_combo(combo: &str) -> Result<(u32, u32), &'static str> {
    let trimmed = combo.trim();
    if trimmed.is_empty() { return Err("EMPTY"); }
    let mut mods = 0u32;
    let mut vk = 0u32;
    let mut keys = 0usize;
    for raw in trimmed.split('+') {
        let t = raw.trim();
        if t.is_empty() { continue; }
        if t.eq_ignore_ascii_case("ctrl") || t.eq_ignore_ascii_case("control") {
            mods |= MOD_CONTROL;
        } else if t.eq_ignore_ascii_case("alt") {
            mods |= MOD_ALT;
        } else if t.eq_ignore_ascii_case("shift") {
            mods |= MOD_SHIFT;
        } else if t.eq_ignore_ascii_case("win") || t.eq_ignore_ascii_case("meta") || t.eq_ignore_ascii_case("super") {
            mods |= MOD_WIN;
        } else {
            vk = lookup_vk(t).ok_or("UNKNOWN_KEY")?;
            keys += 1;
        }
    }
    if keys != 1 { return Err("INVALID_COMBO"); }
    Ok((mods, vk))
}

struct Outbox(Mutex<Stdout>);

impl Outbox {
    fn new() -> Self { Self(Mutex::new(io::stdout())) }
    fn send(&self, json: &str) -> bool {
        let body = json.as_bytes();
        let len = (body.len() as u32).to_le_bytes();
        let Ok(mut out) = self.0.lock() else { return false; };
        out.write_all(&len).is_ok() && out.write_all(body).is_ok() && out.flush().is_ok()
    }
}

enum Cmd {
    Pause,
    Set(Vec<(String, String)>),
}

struct Hotkeys {
    map: HashMap<i32, String>,
    next_id: i32,
}

impl Hotkeys {
    fn new() -> Self { Self { map: HashMap::new(), next_id: 1 } }

    fn clear(&mut self) {
        for &id in self.map.keys() {
            unsafe { UnregisterHotKey(0, id); }
        }
        self.map.clear();
    }

    fn apply(&mut self, bindings: &[(String, String)]) -> String {
        self.clear();
        let mut used = HashSet::new();
        let mut out = String::with_capacity(256);
        out.push_str("{\"type\":\"hotkeys_status\",\"version\":");
        out.push_str(&json_escape(HOST_VERSION));
        out.push_str(",\"results\":{");

        for (i, (act, raw)) in bindings.iter().enumerate() {
            if i > 0 { out.push(','); }
            out.push_str(&json_escape(act));
            out.push(':');

            let combo = raw.trim();
            if combo.is_empty() {
                out.push_str("{\"ok\":true,\"combo\":\"\"}");
                continue;
            }
            let (mods, vk) = match parse_combo(combo) {
                Ok(p) => p,
                Err(code) => {
                    out.push_str("{\"ok\":false,\"combo\":");
                    out.push_str(&json_escape(combo));
                    out.push_str(",\"error\":");
                    out.push_str(&json_escape(code));
                    out.push('}');
                    continue;
                }
            };
            if !used.insert((mods, vk)) {
                out.push_str("{\"ok\":false,\"combo\":");
                out.push_str(&json_escape(combo));
                out.push_str(",\"error\":\"DUPLICATE\"}");
                continue;
            }
            let flags = if act == "volume_up" || act == "volume_down" { mods } else { mods | MOD_NOREPEAT };
            let id = self.next_id;
            self.next_id = self.next_id.wrapping_add(1).max(1);
            if unsafe { RegisterHotKey(0, id, flags, vk) != 0 } {
                self.map.insert(id, act.clone());
                out.push_str("{\"ok\":true,\"combo\":");
                out.push_str(&json_escape(combo));
                out.push('}');
            } else {
                let code = unsafe { GetLastError() };
                let err = if code == ERROR_HOTKEY_ALREADY_REGISTERED { "IN_USE" } else { "REGISTER_FAILED" };
                out.push_str("{\"ok\":false,\"combo\":");
                out.push_str(&json_escape(combo));
                out.push_str(",\"error\":");
                out.push_str(&json_escape(err));
                out.push_str(",\"code\":");
                out.push_str(&code.to_string());
                out.push('}');
            }
        }
        out.push_str("}}");
        out
    }
}

fn read_loop(main_tid: u32, queue: Arc<Mutex<VecDeque<Cmd>>>, outbox: Arc<Outbox>) {
    let mut stdin = io::stdin().lock();
    let mut hdr = [0u8; 4];
    loop {
        if stdin.read_exact(&mut hdr).is_err() { break; }
        let len = u32::from_le_bytes(hdr) as usize;
        if len == 0 || len > MAX_MESSAGE_BYTES { break; }
        let mut buf = vec![0u8; len];
        if stdin.read_exact(&mut buf).is_err() { break; }
        let Ok(raw) = std::str::from_utf8(&buf) else { continue; };
        let Some(msg) = parse_json(raw) else { continue; };
        let Some(kind) = msg.get("type").and_then(JsonVal::as_str) else { continue; };
        match kind {
            "ping" => { if !outbox.send("{\"type\":\"pong\"}") { break; } }
            "pong" => {}
            "pause_hotkeys" => {
                if let Ok(mut q) = queue.lock() { q.push_back(Cmd::Pause); }
                unsafe { PostThreadMessageW(main_tid, WM_APP_CMD, 0, 0); }
            }
            "set_hotkeys" => {
                let mut pairs = Vec::new();
                if let Some(JsonVal::Obj(entries)) = msg.get("bindings") {
                    for (k, v) in entries {
                        pairs.push((k.clone(), v.as_str().unwrap_or("").to_string()));
                    }
                }
                if let Ok(mut q) = queue.lock() { q.push_back(Cmd::Set(pairs)); }
                unsafe { PostThreadMessageW(main_tid, WM_APP_CMD, 0, 0); }
            }
            _ => {}
        }
    }
    unsafe { PostThreadMessageW(main_tid, WM_QUIT, 0, 0); }
}

fn run_native_host() {
    let main_tid = unsafe { GetCurrentThreadId() };
    let mut msg = MSG { hwnd: 0, message: 0, w_param: 0, l_param: 0, time: 0, pt: POINT { x: 0, y: 0 } };
    unsafe { PeekMessageW(&mut msg, 0, 0, 0, PM_NOREMOVE); }

    let timer_id = unsafe { SetTimer(0, 0, KEEP_ALIVE_MS, 0) };
    let queue = Arc::new(Mutex::new(VecDeque::new()));
    let outbox = Arc::new(Outbox::new());

    {
        let q = Arc::clone(&queue);
        let o = Arc::clone(&outbox);
        thread::spawn(move || read_loop(main_tid, q, o));
    }

    let mut hotkeys = Hotkeys::new();
    loop {
        if unsafe { GetMessageW(&mut msg, 0, 0, 0) <= 0 } { break; }
        match msg.message {
            WM_HOTKEY => {
                let id = msg.w_param as i32;
                if let Some(act) = hotkeys.map.get(&id) {
                    let payload = format!("{{\"type\":\"hotkey\",\"action\":{}}}", json_escape(act));
                    if !outbox.send(&payload) { break; }
                }
            }
            WM_TIMER => {
                if !outbox.send("{\"type\":\"ping\"}") { break; }
            }
            WM_APP_CMD => {
                let cmds: Vec<Cmd> = match queue.lock() {
                    Ok(mut q) => q.drain(..).collect(),
                    Err(_) => break,
                };
                for cmd in cmds {
                    let ok = match cmd {
                        Cmd::Pause => {
                            hotkeys.clear();
                            outbox.send("{\"type\":\"hotkeys_paused\"}")
                        }
                        Cmd::Set(b) => outbox.send(&hotkeys.apply(&b)),
                    };
                    if !ok {
                        hotkeys.clear();
                        if timer_id != 0 { unsafe { KillTimer(0, timer_id); } }
                        return;
                    }
                }
            }
            _ => {}
        }
    }

    hotkeys.clear();
    if timer_id != 0 { unsafe { KillTimer(0, timer_id); } }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.iter().any(|a| a == "--install") {
        if do_install().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if args.iter().any(|a| a == "--uninstall") {
        let _ = do_uninstall();
        return;
    }
    if args.iter().any(|a| a == "--host") || is_stdin_pipe() {
        run_native_host();
    } else {
        run_interactive_setup();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combo_parsing() {
        assert_eq!(parse_combo("Ctrl+Alt+P"), Ok((MOD_CONTROL | MOD_ALT, b'P' as u32)));
        assert_eq!(parse_combo("Ctrl+Alt+Right"), Ok((MOD_CONTROL | MOD_ALT, 0x27)));
        assert_eq!(parse_combo("MediaPlayPause"), Ok((0, 0xB3)));
        assert_eq!(parse_combo("F13"), Ok((0, 0x7C)));
        assert_eq!(parse_combo("NumpadAdd"), Ok((0, 0x6B)));
        assert_eq!(parse_combo("Ctrl+Alt+Nope"), Err("UNKNOWN_KEY"));
        assert_eq!(parse_combo("Ctrl+Shift"), Err("INVALID_COMBO"));
    }

    #[test]
    fn json_roundtrip() {
        let v = parse_json(r#"{"type":"set_hotkeys","bindings":{"like":"Ctrl+Alt+L","mute":""}}"#).unwrap();
        assert_eq!(v.get("type").and_then(JsonVal::as_str), Some("set_hotkeys"));
        assert_eq!(v.get("bindings").unwrap().get("like").and_then(JsonVal::as_str), Some("Ctrl+Alt+L"));
        assert_eq!(json_escape("C:\\a\\b\"c"), "\"C:\\\\a\\\\b\\\"c\"");
    }
}

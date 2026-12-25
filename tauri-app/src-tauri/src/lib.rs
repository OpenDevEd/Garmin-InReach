//! inReach app, Rust side: talks to Garmin's IPC Inbound API (V2), holds the API key, and keeps
//! two logs. Everything else (interpreting answers, warnings) is in the web side (src/).
//!
//! Transparency rules:
//! - Every API call, free or charged, returns a full CallRecord (URL, headers with the key masked,
//!   body, status, time taken, raw answer) and is appended to calls.jsonl.
//! - Commands (POST) are charged: they are only sent with confirmed=true, only to the three known
//!   command paths, and are appended to commands.jsonl in the same format as inreach.py, so the
//!   script and the app see each other's commands (on desktop they share the file).
//! - dry_run returns the CallRecord without sending anything.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tauri::Manager;

const DEFAULT_URL: &str = "https://ipcinbound.inreachapp.com/api";
/// The only POST paths the app sends (all charged).
const COMMAND_PATHS: [&str; 3] = ["Location/LocationRequest", "Tracking/Tracking", "Tracking/Interval"];

static CALL_ID: AtomicU64 = AtomicU64::new(1);
static LOG_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

// ------------------------------------------------------------------ config

#[derive(Serialize, Clone, Default)]
struct Config {
    /// File the config was read from ("" if none found).
    path: String,
    /// Where settings are saved (the file read, or the default location).
    save_path: String,
    key_set: bool,
    /// Last 4 characters only.
    key_masked: String,
    imei: String,
    url: String,
    expires_ddmmyyyy: String,
    command_log: String,
    call_log: String,
    /// Places searched, in order, for transparency.
    searched: Vec<String>,
}

struct RawConf {
    path: Option<PathBuf>,
    values: Vec<(String, String)>,
}

impl RawConf {
    fn get(&self, k: &str) -> Option<String> {
        self.values.iter().find(|(kk, _)| kk == k).map(|(_, v)| v.clone())
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Config candidates, as in inreach.py where it makes sense for an app:
/// $INREACH_CONF, then (desktop) ~/.config/garmin/apikey.conf, then the app's own config folder.
fn config_candidates(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut c = Vec::new();
    if let Some(p) = std::env::var_os("INREACH_CONF") {
        c.push(PathBuf::from(p));
    }
    #[cfg(desktop)]
    if let Some(h) = home() {
        c.push(h.join(".config/garmin/apikey.conf"));
    }
    if let Ok(d) = app.path().app_config_dir() {
        c.push(d.join("apikey.conf"));
    }
    c
}

fn parse_conf(text: &str) -> Vec<(String, String)> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.split_once('=').map(|(k, v)| (k.trim().to_string(), v.trim().to_string())))
        .collect()
}

fn read_conf(app: &tauri::AppHandle) -> RawConf {
    for p in config_candidates(app) {
        if let Ok(t) = fs::read_to_string(&p) {
            return RawConf { path: Some(p), values: parse_conf(&t) };
        }
    }
    RawConf { path: None, values: vec![] }
}

fn default_save_path(app: &tauri::AppHandle) -> PathBuf {
    #[cfg(desktop)]
    if let Some(h) = home() {
        return h.join(".config/garmin/apikey.conf");
    }
    app.path().app_config_dir().unwrap_or_default().join("apikey.conf")
}

/// Same rule as inreach.py on desktop: $INREACH_COMMAND_LOG, command_log= in the config,
/// $XDG_STATE_HOME/garmin/commands.jsonl. On Android: the app's own data folder.
fn state_dir(app: &tauri::AppHandle) -> PathBuf {
    #[cfg(desktop)]
    {
        let _ = app;
        let state = std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .or_else(|| home().map(|h| h.join(".local/state")))
            .unwrap_or_default();
        state.join("garmin")
    }
    #[cfg(mobile)]
    {
        app.path().app_local_data_dir().unwrap_or_default()
    }
}

fn command_log_path(app: &tauri::AppHandle, conf: &RawConf) -> PathBuf {
    if let Some(p) = std::env::var_os("INREACH_COMMAND_LOG") {
        return PathBuf::from(p);
    }
    if let Some(p) = conf.get("command_log") {
        if let (Some(rest), Some(h)) = (p.strip_prefix("~/"), home()) {
            return h.join(rest);
        }
        return PathBuf::from(p);
    }
    state_dir(app).join("commands.jsonl")
}

fn call_log_path(app: &tauri::AppHandle) -> PathBuf {
    state_dir(app).join("calls.jsonl")
}

fn mask(key: &str) -> String {
    // Only the last 4 characters, enough to tell keys apart in the logs.
    let n = key.chars().count();
    if n <= 8 {
        return "*".repeat(n);
    }
    let last: String = key.chars().skip(n - 4).collect();
    format!("****{last}")
}

#[tauri::command]
fn config_get(app: tauri::AppHandle) -> Config {
    let conf = read_conf(&app);
    let key = conf.get("key").unwrap_or_default();
    Config {
        path: conf.path.as_ref().map(|p| p.display().to_string()).unwrap_or_default(),
        save_path: conf.path.clone().unwrap_or_else(|| default_save_path(&app)).display().to_string(),
        key_set: !key.is_empty(),
        key_masked: mask(&key),
        imei: conf.get("imei").unwrap_or_default().replace(' ', ""),
        url: conf.get("url").unwrap_or_else(|| DEFAULT_URL.to_string()),
        expires_ddmmyyyy: conf.get("expires_ddmmyyyy").unwrap_or_default(),
        command_log: command_log_path(&app, &conf).display().to_string(),
        call_log: call_log_path(&app).display().to_string(),
        searched: config_candidates(&app).iter().map(|p| p.display().to_string()).collect(),
    }
}

#[derive(Deserialize)]
struct ConfigUpdate {
    /// None or "" keeps the current key.
    key: Option<String>,
    imei: String,
    url: String,
    expires_ddmmyyyy: String,
}

/// Rewrites the config file in place: known keys updated, other lines (comments, command_log=)
/// kept. Created with mode 600 on Unix.
#[tauri::command]
fn config_set(app: tauri::AppHandle, update: ConfigUpdate) -> Result<Config, String> {
    let conf = read_conf(&app);
    let path = conf.path.clone().unwrap_or_else(|| default_save_path(&app));
    let old = fs::read_to_string(&path).unwrap_or_default();
    let mut want: Vec<(&str, String)> = vec![
        ("imei", update.imei.replace(' ', "")),
        ("url", update.url.trim().to_string()),
        ("expires_ddmmyyyy", update.expires_ddmmyyyy.trim().to_string()),
    ];
    if let Some(k) = update.key.as_ref().map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        want.push(("key", k));
    }
    let mut out = Vec::new();
    let mut done: Vec<&str> = Vec::new();
    for line in old.lines() {
        let k = line.split_once('=').map(|(k, _)| k.trim()).unwrap_or("");
        if let Some((name, v)) = want.iter().find(|(n, _)| *n == k && !line.trim_start().starts_with('#')) {
            if !(*name == "url" && v == DEFAULT_URL) && !v.is_empty() {
                out.push(format!("{name}={v}"));
            }
            done.push(name);
        } else {
            out.push(line.to_string());
        }
    }
    for (name, v) in &want {
        if !done.contains(name) && !v.is_empty() && !(*name == "url" && v == DEFAULT_URL) {
            out.push(format!("{name}={v}"));
        }
    }
    if let Some(d) = path.parent() {
        fs::create_dir_all(d).map_err(|e| format!("cannot create {}: {e}", d.display()))?;
    }
    write_private(&path, &(out.join("\n") + "\n")).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    Ok(config_get(app))
}

fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    let mut o = OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path)?.write_all(text.as_bytes())
}

// ------------------------------------------------------------------ API calls

#[derive(Serialize, Clone)]
struct CallRecord {
    id: u64,
    /// UTC, RFC 3339.
    time: String,
    method: String,
    path: String,
    /// Full URL with query; the key is never in the URL.
    url: String,
    /// Headers as sent, the key masked.
    headers: Vec<(String, String)>,
    body: Option<Value>,
    dry_run: bool,
    /// True for POSTs to command paths (charged).
    charged: bool,
    status: Option<u16>,
    duration_ms: Option<u64>,
    /// Answer exactly as received.
    response_text: Option<String>,
    /// The same, parsed, if it is JSON.
    response_json: Option<Value>,
    /// Network or HTTP error, in words.
    error: Option<String>,
    /// Problems writing the logs (shown, never hidden).
    log_errors: Vec<String>,
}

#[derive(Deserialize)]
struct CallArgs {
    method: String,
    path: String,
    #[serde(default)]
    params: Vec<(String, String)>,
    body: Option<Value>,
    #[serde(default)]
    dry_run: bool,
    /// Must be true to send a charged command.
    #[serde(default)]
    confirmed: bool,
    timeout_s: Option<u64>,
}

fn append_line(path: &Path, v: &Value) -> Result<(), String> {
    if let Some(d) = path.parent() {
        fs::create_dir_all(d).map_err(|e| format!("cannot create {}: {e}", d.display()))?;
    }
    // Calls run in parallel: one lock for all log writes, and each line in a single write, so
    // lines never interleave (they did before 25 Dec 2026).
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    f.write_all(format!("{v}\n").as_bytes())
        .map_err(|e| format!("cannot write {}: {e}", path.display()))
}

#[tauri::command]
async fn api_call(app: tauri::AppHandle, args: CallArgs) -> Result<CallRecord, String> {
    let conf = read_conf(&app);
    let key = conf.get("key").unwrap_or_default();
    let base = conf.get("url").unwrap_or_else(|| DEFAULT_URL.to_string());
    let method = args.method.to_uppercase();
    let path = args.path.trim_start_matches('/').to_string();
    let charged = method == "POST";
    if method != "GET" && method != "POST" {
        return Err(format!("method {method} is not used by this app"));
    }
    if charged && !COMMAND_PATHS.contains(&path.as_str()) {
        return Err(format!("POST {path} refused: the app only sends {}", COMMAND_PATHS.join(", ")));
    }
    if charged && !args.dry_run && !args.confirmed {
        return Err("a charged command needs confirmation".into());
    }
    if key.is_empty() && !args.dry_run {
        return Err("no API key: add it under Settings".into());
    }

    let mut url = reqwest::Url::parse(&format!("{}/{}", base.trim_end_matches('/'), path))
        .map_err(|e| format!("bad URL: {e}"))?;
    let params: Vec<_> = args.params.iter().filter(|(_, v)| !v.is_empty()).collect();
    if !params.is_empty() {
        url.query_pairs_mut().extend_pairs(params);
    }
    let mut headers = vec![
        ("X-API-Key".to_string(), mask(&key)),
        ("Accept".to_string(), "application/json".to_string()),
    ];
    if charged {
        headers.push(("Content-Type".into(), "application/json".into()));
    }
    let mut rec = CallRecord {
        id: CALL_ID.fetch_add(1, Ordering::SeqCst),
        time: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        method: method.clone(),
        path: path.clone(),
        url: url.to_string(),
        headers,
        body: args.body.clone(),
        dry_run: args.dry_run,
        charged,
        status: None,
        duration_ms: None,
        response_text: None,
        response_json: None,
        error: None,
        log_errors: vec![],
    };

    if !args.dry_run {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(args.timeout_s.unwrap_or(30)))
            .build()
            .map_err(|e| e.to_string())?;
        let mut req = if charged { client.post(url) } else { client.get(url) };
        req = req.header("X-API-Key", &key).header("Accept", "application/json");
        if let Some(b) = &args.body {
            req = req.json(b);
        }
        let started = Instant::now();
        match req.send().await {
            Ok(resp) => {
                rec.status = Some(resp.status().as_u16());
                let ok = resp.status().is_success();
                let text = resp.text().await.unwrap_or_default();
                rec.duration_ms = Some(started.elapsed().as_millis() as u64);
                rec.response_json = serde_json::from_str(&text).ok();
                if !ok {
                    let detail = rec
                        .response_json
                        .as_ref()
                        .and_then(|j| j.get("Description").or_else(|| j.get("Message")))
                        .and_then(|v| v.as_str())
                        .map(str::to_string)
                        .unwrap_or_else(|| text.chars().take(500).collect());
                    rec.error = Some(format!("HTTP {}: {}", rec.status.unwrap_or(0), detail.trim()));
                }
                rec.response_text = Some(text);
            }
            Err(e) => {
                rec.duration_ms = Some(started.elapsed().as_millis() as u64);
                rec.error = Some(if e.is_timeout() {
                    format!("no answer within {} s", args.timeout_s.unwrap_or(30))
                } else {
                    format!("cannot reach {base}: {e}")
                });
            }
        }
    }

    // Log every call (the key is masked in the record).
    let rec_json = serde_json::to_value(&rec).unwrap_or(Value::Null);
    if let Err(e) = append_line(&call_log_path(&app), &rec_json) {
        rec.log_errors.push(e);
    }
    // Commands also go to the command log, in inreach.py's format, when they reached Garmin.
    if charged && !args.dry_run && rec.status.is_some_and(|s| (200..300).contains(&s)) {
        let entry = serde_json::json!({
            "time": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            "path": path,
            "body": args.body,
            "answer": rec.response_json,
            "source": "tauri-app",
        });
        if let Err(e) = append_line(&command_log_path(&app, &conf), &entry) {
            rec.log_errors.push(e);
        }
    }
    Ok(rec)
}

/// The command log (shared with inreach.py on desktop): one JSON object per line.
#[tauri::command]
fn commands_read(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    let conf = read_conf(&app);
    let p = command_log_path(&app, &conf);
    match fs::read_to_string(&p) {
        Ok(t) => Ok(t.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("cannot read {}: {e}", p.display())),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![config_get, config_set, api_call, commands_read])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

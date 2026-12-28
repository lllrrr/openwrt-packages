//! Pure-Rust read-only GeoIP v2/v3 `.xdb` reader & status reporter for Zora v4.
//!
//! Matches `root/usr/lib/lua/zora/geoip.lua` 1:1 in M1 (strictly read-only:
//! reads `/etc/zora/geoip.json`, discovers local-first `.xdb` candidates,
//! maintains lazy file handles with a 4096-entry cache, and reports the exact
//! `geoipstatus` JSON contract with `overlay_free_kb` via `statvfs`).

pub mod xdb;

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub use xdb::{
    inspect_xdb, is_private_v4, is_private_v6, parse_ip_str, IpFamily, XdbError, XdbInfo,
    HEADER_LEN,
};

const CACHE_MAX: usize = 4096;

pub const DEFAULT_V4_CANDIDATES: &[&str] = &[
    "/etc/zora/ipdb/ip2region_v4.xdb",
    "/etc/zora/ipdb/custom_v4.xdb",
    "/etc/config/lucky.daji/ipdb/ip2region_v4.xdb",
    "/usr/share/ip2region/ip2region_v4.xdb",
    "/etc/ip2region/ip2region_v4.xdb",
];

pub const DEFAULT_V6_CANDIDATES: &[&str] = &[
    "/etc/zora/ipdb/ip2region_v6.xdb",
    "/etc/zora/ipdb/custom_v6.xdb",
    "/etc/config/lucky.daji/ipdb/ip2region_v6.xdb",
    "/usr/share/ip2region/ip2region_v6.xdb",
    "/etc/ip2region/ip2region_v6.xdb",
];

struct PresetDef {
    id: &'static str,
    family: IpFamily,
    name_zh: &'static str,
    name_en: &'static str,
    desc_zh: &'static str,
    desc_en: &'static str,
    size_mb: u32,
    filename: &'static str,
    url: &'static str,
}

const PRESETS: &[PresetDef] = &[
    PresetDef {
        id: "ip2region_v4",
        family: IpFamily::V4,
        name_zh: "IP2Region IPv4 (官方)",
        name_en: "IP2Region IPv4 (Official)",
        desc_zh: "国内省市与运营商精准，~10.6 MB · Apache-2.0",
        desc_en: "Accurate CN/global IPv4 regions & ISP, ~10.6 MB · Apache-2.0",
        size_mb: 11,
        filename: "ip2region_v4.xdb",
        url: "https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v4.xdb",
    },
    PresetDef {
        id: "ip2region_v6",
        family: IpFamily::V6,
        name_zh: "IP2Region IPv6 (官方)",
        name_en: "IP2Region IPv6 (Official)",
        desc_zh: "IPv6 全球归属地与运营商，~35.6 MB · Apache-2.0",
        desc_en: "Global IPv6 regions & ISP, ~35.6 MB · Apache-2.0",
        size_mb: 36,
        filename: "ip2region_v6.xdb",
        url: "https://raw.githubusercontent.com/lionsoul2014/ip2region/master/data/ip2region_v6.xdb",
    },
];

fn country_cc(country: &str) -> &'static str {
    match country {
        "中国" | "China" => "CN",
        "香港" => "HK",
        "澳门" => "MO",
        "台湾" => "TW",
        "美国" => "US",
        "日本" => "JP",
        "新加坡" => "SG",
        "韩国" => "KR",
        "英国" => "GB",
        "德国" => "DE",
        "法国" => "FR",
        "加拿大" => "CA",
        "澳大利亚" => "AU",
        "俄罗斯" => "RU",
        "荷兰" => "NL",
        "印度" => "IN",
        _ => "",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeoFields {
    pub cc: String,
    pub country: String,
    pub province: String,
    pub city: String,
    pub isp: String,
    pub raw: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeoIpConfigDoc {
    #[serde(default)]
    pub v4_path: String,
    #[serde(default)]
    pub v6_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FamilyStatus {
    pub active: bool,
    pub path: String,
    pub source: String,
    pub size: u64,
    pub mtime: u64,
    pub version: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip_version: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalFoundEntry {
    pub path: String,
    pub family: IpFamily,
    pub source: String,
    pub size: u64,
    pub mtime: u64,
    pub version: u16,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresetStatus {
    pub id: String,
    pub family: IpFamily,
    pub name_zh: String,
    pub name_en: String,
    pub desc_zh: String,
    pub desc_en: String,
    pub size_mb: u32,
    pub filename: String,
    pub url: String,
    pub installed: bool,
    pub active: bool,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeoIpStatus {
    pub success: bool,
    pub v4: FamilyStatus,
    pub v6: FamilyStatus,
    pub local_found: Vec<LocalFoundEntry>,
    pub presets: Vec<PresetStatus>,
    pub overlay_free_kb: u64,
    pub download: Option<serde_json::Value>,
    pub config: GeoIpConfigDoc,
}

#[derive(Debug, Clone)]
pub struct GeoIpConfig {
    pub cfg_file: PathBuf,
    pub managed_dir: PathBuf,
    pub dl_status_file: PathBuf,
    pub v4_candidates: Vec<PathBuf>,
    pub v6_candidates: Vec<PathBuf>,
    pub overlay_path: PathBuf,
}

impl Default for GeoIpConfig {
    fn default() -> Self {
        Self {
            cfg_file: PathBuf::from("/etc/zora/geoip.json"),
            managed_dir: PathBuf::from("/etc/zora/ipdb"),
            dl_status_file: PathBuf::from("/tmp/zora-geoip-dl.json"),
            v4_candidates: DEFAULT_V4_CANDIDATES.iter().map(PathBuf::from).collect(),
            v6_candidates: DEFAULT_V6_CANDIDATES.iter().map(PathBuf::from).collect(),
            overlay_path: PathBuf::from("/overlay"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileSig {
    ino: u64,
    mtime: u64,
    size: u64,
}

fn file_sig(path: &Path) -> Option<FileSig> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(FileSig {
            ino: meta.ino(),
            mtime: meta.mtime().max(0) as u64,
            size: meta.len(),
        })
    }
    #[cfg(not(unix))]
    {
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        Some(FileSig {
            ino: 0,
            mtime,
            size: meta.len(),
        })
    }
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(unix)]
pub fn statvfs_free_kb(path: &Path) -> u64 {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) else {
        return 0;
    };
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(cpath.as_ptr(), &mut st) };
    if rc != 0 {
        return 0;
    }
    let block_size = if st.f_frsize > 0 {
        st.f_frsize as u64
    } else {
        st.f_bsize as u64
    };
    (st.f_bavail as u64).saturating_mul(block_size) / 1024
}

#[cfg(not(unix))]
pub fn statvfs_free_kb(_path: &Path) -> u64 {
    0
}

fn clean_geo_token(v: &str) -> String {
    let s = v.trim();
    if s.is_empty() || s == "0" || s == "内网IP" || s == "未知" {
        return String::new();
    }
    let low = s.to_ascii_lowercase();
    if low == "reserved" || low == "private" || low == "unknown" {
        return String::new();
    }
    s.to_string()
}

/// Parse raw ip2region v2/v3 pipe-delimited string into structured `GeoFields`.
pub fn parse_fields(raw: &str) -> Option<GeoFields> {
    if raw.is_empty() {
        return None;
    }
    let parts: Vec<&str> = raw.split('|').collect();
    let get = |idx: usize| parts.get(idx).copied().unwrap_or("");

    let p4_trim = get(4).trim();
    let is_iso2 = p4_trim.len() == 2 && p4_trim.bytes().all(|b| b.is_ascii_alphabetic());

    let (country, province, city, isp, mut cc) = if parts.len() >= 5 && is_iso2 {
        // ip2region v3: Country|Province|City|ISP|ISO
        (
            clean_geo_token(get(0)),
            clean_geo_token(get(1)),
            clean_geo_token(get(2)),
            clean_geo_token(get(3)),
            p4_trim.to_ascii_uppercase(),
        )
    } else if parts.len() >= 5 {
        // ip2region v2: Country|Region|Province|City|ISP
        (
            clean_geo_token(get(0)),
            clean_geo_token(get(2)),
            clean_geo_token(get(3)),
            clean_geo_token(get(4)),
            String::new(),
        )
    } else {
        // 4-field or shorter: Country|Province|City|ISP
        (
            clean_geo_token(get(0)),
            clean_geo_token(get(1)),
            clean_geo_token(get(2)),
            clean_geo_token(get(3)),
            String::new(),
        )
    };

    if cc.is_empty() && !country.is_empty() {
        cc = country_cc(&country).to_string();
    }

    if country.is_empty()
        && province.is_empty()
        && city.is_empty()
        && isp.is_empty()
        && cc.is_empty()
    {
        return None;
    }

    Some(GeoFields {
        cc,
        country,
        province,
        city,
        isp,
        raw: raw.to_string(),
    })
}

fn strip_admin_suffix(s: &str) -> &str {
    let s = s.strip_suffix("特别行政区").unwrap_or(s);
    let s = s.strip_suffix("省").unwrap_or(s);
    s.strip_suffix("市").unwrap_or(s)
}

fn norm_dedup(s: &str) -> String {
    strip_admin_suffix(s).to_lowercase()
}

/// Format structured `GeoFields` into deduplicated concise label (e.g. `"上海 · 电信"`).
pub fn format_short(f: &GeoFields) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    fn push(parts: &mut Vec<String>, seen: &mut HashSet<String>, s: &str) {
        if s.is_empty() {
            return;
        }
        let k = norm_dedup(s);
        if k.is_empty() || seen.contains(&k) {
            return;
        }
        seen.insert(k);
        parts.push(s.to_string());
    }

    if f.country == "中国" || f.country == "China" {
        if !f.province.is_empty() {
            push(&mut parts, &mut seen, strip_admin_suffix(&f.province));
        }
        if !f.city.is_empty() {
            push(&mut parts, &mut seen, f.city.strip_suffix("市").unwrap_or(&f.city));
        }
        if parts.is_empty() {
            push(&mut parts, &mut seen, &f.country);
        }
    } else {
        push(&mut parts, &mut seen, &f.country);
        if parts.is_empty() {
            push(&mut parts, &mut seen, &f.province);
            push(&mut parts, &mut seen, &f.city);
        }
    }

    push(&mut parts, &mut seen, &f.isp);
    parts.join(" · ")
}

struct OpenSlot {
    file: File,
    path: PathBuf,
    sig: Option<FileSig>,
    stat_ts: u64,
    explicit: String,
    cand_idx: usize,
}

#[derive(Default)]
struct FamilySlot {
    open: Option<OpenSlot>,
    miss_ts: u64,
}

#[derive(Default)]
struct GeoIpState {
    v4: FamilySlot,
    v6: FamilySlot,
    cache: HashMap<String, Option<String>>,
    cfg_doc: Option<GeoIpConfigDoc>,
    cfg_sig: Option<FileSig>,
    cfg_ts: u64,
}

pub struct GeoIpManager {
    config: GeoIpConfig,
    state: Mutex<GeoIpState>,
}

impl GeoIpManager {
    pub fn new(config: GeoIpConfig) -> Self {
        Self {
            config,
            state: Mutex::new(GeoIpState::default()),
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(GeoIpConfig::default())
    }

    pub fn close_all(&self) {
        if let Ok(mut st) = self.state.lock() {
            st.v4 = FamilySlot::default();
            st.v6 = FamilySlot::default();
            st.cache.clear();
            st.cfg_doc = None;
            st.cfg_sig = None;
            st.cfg_ts = 0;
        }
    }

    fn load_cfg_locked(&self, st: &mut GeoIpState, now: u64) -> GeoIpConfigDoc {
        if let Some(ref doc) = st.cfg_doc {
            if st.cfg_ts == now {
                return doc.clone();
            }
        }
        st.cfg_ts = now;
        let sig = file_sig(&self.config.cfg_file);
        if st.cfg_doc.is_some() && st.cfg_sig == sig {
            return st.cfg_doc.clone().unwrap_or_default();
        }

        let doc = fs::read_to_string(&self.config.cfg_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<GeoIpConfigDoc>(&raw).ok())
            .map(|d| GeoIpConfigDoc {
                v4_path: d.v4_path.trim().to_string(),
                v6_path: d.v6_path.trim().to_string(),
            })
            .unwrap_or_default();

        st.cfg_doc = Some(doc.clone());
        st.cfg_sig = sig;
        doc
    }

    fn candidates_for(&self, fam: IpFamily) -> &[PathBuf] {
        match fam {
            IpFamily::V4 => &self.config.v4_candidates,
            IpFamily::V6 => &self.config.v6_candidates,
        }
    }

    fn resolve_path(
        &self,
        fam: IpFamily,
        cfg_doc: &GeoIpConfigDoc,
    ) -> Option<(PathBuf, XdbInfo, Option<FileSig>, String, usize)> {
        let explicit = match fam {
            IpFamily::V4 => cfg_doc.v4_path.as_str(),
            IpFamily::V6 => cfg_doc.v6_path.as_str(),
        };

        if !explicit.is_empty() {
            let p = PathBuf::from(explicit);
            if let Ok(info) = inspect_xdb(&p) {
                if info.ok && info.family == fam {
                    let sig = file_sig(&p);
                    return Some((p, info, sig, explicit.to_string(), 0));
                }
            }
            return None;
        }

        for (idx, p) in self.candidates_for(fam).iter().enumerate() {
            if let Some(sig) = file_sig(p) {
                if sig.size > HEADER_LEN as u64 {
                    if let Ok(info) = inspect_xdb(p) {
                        if info.ok && info.family == fam {
                            return Some((p.clone(), info, Some(sig), String::new(), idx + 1));
                        }
                    }
                }
            }
        }
        None
    }

    fn has_higher_candidate(&self, fam: IpFamily, cur_idx: usize) -> bool {
        if cur_idx <= 1 {
            return false;
        }
        for p in self.candidates_for(fam).iter().take(cur_idx - 1) {
            if let Some(sig) = file_sig(p) {
                if sig.size > HEADER_LEN as u64 {
                    return true;
                }
            }
        }
        false
    }

    fn ensure_open_locked(&self, st: &mut GeoIpState, fam: IpFamily, now: u64) -> bool {
        let cfg_doc = self.load_cfg_locked(st, now);
        let explicit = match fam {
            IpFamily::V4 => cfg_doc.v4_path.clone(),
            IpFamily::V6 => cfg_doc.v6_path.clone(),
        };

        let needs_reopen = {
            let slot = match fam {
                IpFamily::V4 => &mut st.v4,
                IpFamily::V6 => &mut st.v6,
            };
            if let Some(ref mut open) = slot.open {
                if open.stat_ts == now {
                    return true;
                }
                open.stat_ts = now;
                let cur_sig = file_sig(&open.path);
                let still_valid = cur_sig.is_some()
                    && cur_sig == open.sig
                    && explicit == open.explicit
                    && !(explicit.is_empty() && self.has_higher_candidate(fam, open.cand_idx));
                if still_valid {
                    return true;
                }
                true
            } else {
                if slot.miss_ts == now {
                    return false;
                }
                false
            }
        };

        if needs_reopen {
            match fam {
                IpFamily::V4 => st.v4.open = None,
                IpFamily::V6 => st.v6.open = None,
            }
            st.cache.clear();
        }

        let Some((path, _info, sig, resolved_explicit, cand_idx)) =
            self.resolve_path(fam, &cfg_doc)
        else {
            match fam {
                IpFamily::V4 => st.v4.miss_ts = now,
                IpFamily::V6 => st.v6.miss_ts = now,
            }
            return false;
        };

        match File::open(&path) {
            Ok(file) => {
                let open = OpenSlot {
                    file,
                    path,
                    sig,
                    stat_ts: now,
                    explicit: resolved_explicit,
                    cand_idx,
                };
                match fam {
                    IpFamily::V4 => {
                        st.v4.open = Some(open);
                        st.v4.miss_ts = 0;
                    }
                    IpFamily::V6 => {
                        st.v6.open = Some(open);
                        st.v6.miss_ts = 0;
                    }
                }
                true
            }
            Err(_) => {
                match fam {
                    IpFamily::V4 => st.v4.miss_ts = now,
                    IpFamily::V6 => st.v6.miss_ts = now,
                }
                false
            }
        }
    }

    fn cache_put(cache: &mut HashMap<String, Option<String>>, ip: String, val: Option<String>) {
        if cache.len() >= CACHE_MAX {
            cache.clear();
        }
        cache.insert(ip, val);
    }

    /// Look up the raw pipe-delimited region string for a public IPv4 or IPv6 address.
    /// Returns `None` for invalid, private, loopback, ULA, or link-local addresses.
    pub fn lookup(&self, ip_raw: &str) -> Option<String> {
        let trimmed = ip_raw.trim();
        let addr = parse_ip_str(trimmed)?;
        let fam = match addr {
            IpAddr::V4(v4) => {
                if is_private_v4(v4) {
                    return None;
                }
                IpFamily::V4
            }
            IpAddr::V6(v6) => {
                if is_private_v6(v6) {
                    return None;
                }
                IpFamily::V6
            }
        };

        let mut st = self.state.lock().ok()?;
        let now = now_unix_secs();
        if !self.ensure_open_locked(&mut st, fam, now) {
            return None;
        }

        if let Some(cached) = st.cache.get(trimmed) {
            return cached.clone();
        }

        let res = match addr {
            IpAddr::V4(v4) => {
                let open = st.v4.open.as_mut()?;
                xdb::lookup_v4_file(&mut open.file, v4).ok().flatten()
            }
            IpAddr::V6(v6) => {
                let open = st.v6.open.as_mut()?;
                xdb::lookup_v6_file(&mut open.file, v6).ok().flatten()
            }
        };

        Self::cache_put(&mut st.cache, trimmed.to_string(), res.clone());
        res
    }

    /// Look up structured `GeoFields` for an IP address.
    pub fn fields(&self, ip: &str) -> Option<GeoFields> {
        let raw = self.lookup(ip)?;
        parse_fields(&raw)
    }

    /// Look up a concise deduplicated display label (e.g. `"上海 · 电信"` or `"香港 · Cloudflare"`).
    pub fn short(&self, ip: &str) -> String {
        self.fields(ip)
            .map(|f| format_short(&f))
            .unwrap_or_default()
    }

    fn classify_source(&self, path: &Path, configured: &str) -> String {
        let p_str = path.to_string_lossy();
        if p_str.is_empty() {
            return "none".to_string();
        }
        let managed_prefix = format!("{}/", self.config.managed_dir.to_string_lossy().trim_end_matches('/'));
        if p_str.starts_with(&managed_prefix) {
            return "managed".to_string();
        }
        if !configured.is_empty() && p_str.as_ref() == configured {
            return "custom".to_string();
        }
        if p_str.contains("lucky") {
            return "lucky".to_string();
        }
        "system".to_string()
    }

    fn overlay_free_kb(&self) -> u64 {
        let candidates = [
            self.config.overlay_path.as_path(),
            self.config.managed_dir.as_path(),
            Path::new("/etc"),
            Path::new("/"),
        ];
        for cand in candidates {
            if cand.exists() {
                return statvfs_free_kb(cand);
            }
        }
        0
    }

    fn read_dl_status(&self) -> Option<serde_json::Value> {
        let raw = fs::read_to_string(&self.config.dl_status_file).ok()?;
        let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
        if val.get("state").is_some() {
            Some(val)
        } else {
            None
        }
    }

    /// Return the exact `geoipstatus` JSON contract (strictly read-only in M1).
    pub fn status(&self) -> GeoIpStatus {
        let cfg_doc = if let Ok(mut st) = self.state.lock() {
            self.load_cfg_locked(&mut st, now_unix_secs())
        } else {
            GeoIpConfigDoc::default()
        };

        let fam_status = |fam: IpFamily| -> FamilyStatus {
            let explicit = match fam {
                IpFamily::V4 => cfg_doc.v4_path.as_str(),
                IpFamily::V6 => cfg_doc.v6_path.as_str(),
            };
            if let Some((path, info, sig, _, _)) = self.resolve_path(fam, &cfg_doc) {
                FamilyStatus {
                    active: true,
                    path: path.to_string_lossy().into_owned(),
                    source: self.classify_source(&path, explicit),
                    size: info.size,
                    mtime: sig.map(|s| s.mtime).unwrap_or(0),
                    version: info.version,
                    ip_version: Some(info.ip_version),
                    created_at: Some(info.created_at),
                }
            } else {
                FamilyStatus {
                    active: false,
                    path: String::new(),
                    source: "none".to_string(),
                    size: 0,
                    mtime: 0,
                    version: 0,
                    ip_version: None,
                    created_at: None,
                }
            }
        };

        let v4 = fam_status(IpFamily::V4);
        let v6 = fam_status(IpFamily::V6);

        let mut local_found: Vec<LocalFoundEntry> = Vec::new();
        let mut seen: HashSet<PathBuf> = HashSet::new();
        let mut probe_path = |p: &Path| {
            if p.as_os_str().is_empty() || !seen.insert(p.to_path_buf()) {
                return;
            }
            let Some(sig) = file_sig(p) else { return };
            if sig.size <= HEADER_LEN as u64 {
                return;
            }
            let Ok(info) = inspect_xdb(p) else { return };
            if !info.ok {
                return;
            }
            let p_str = p.to_string_lossy().into_owned();
            local_found.push(LocalFoundEntry {
                active: p_str == v4.path || p_str == v6.path,
                path: p_str,
                family: info.family,
                source: self.classify_source(p, ""),
                size: info.size,
                mtime: sig.mtime,
                version: info.version,
            });
        };

        if !cfg_doc.v4_path.is_empty() {
            probe_path(Path::new(&cfg_doc.v4_path));
        }
        if !cfg_doc.v6_path.is_empty() {
            probe_path(Path::new(&cfg_doc.v6_path));
        }
        for p in &self.config.v4_candidates {
            probe_path(p);
        }
        for p in &self.config.v6_candidates {
            probe_path(p);
        }

        let presets: Vec<PresetStatus> = PRESETS
            .iter()
            .map(|pr| {
                let tpath = self.config.managed_dir.join(pr.filename);
                let tpath_str = tpath.to_string_lossy().into_owned();
                let info = inspect_xdb(&tpath).ok().filter(|i| i.ok && i.family == pr.family);
                let installed = info.is_some();
                let active = installed
                    && match pr.family {
                        IpFamily::V4 => v4.path == tpath_str,
                        IpFamily::V6 => v6.path == tpath_str,
                    };
                PresetStatus {
                    id: pr.id.to_string(),
                    family: pr.family,
                    name_zh: pr.name_zh.to_string(),
                    name_en: pr.name_en.to_string(),
                    desc_zh: pr.desc_zh.to_string(),
                    desc_en: pr.desc_en.to_string(),
                    size_mb: pr.size_mb,
                    filename: pr.filename.to_string(),
                    url: pr.url.to_string(),
                    installed,
                    active,
                    path: tpath_str,
                    size: info.map(|i| i.size).unwrap_or(0),
                }
            })
            .collect();

        GeoIpStatus {
            success: true,
            v4,
            v6,
            local_found,
            presets,
            overlay_free_kb: self.overlay_free_kb(),
            download: self.read_dl_status(),
            config: cfg_doc,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zora-geoip-test-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Build a synthetic ip2region v3 IPv4 `.xdb` fixture (14-byte LE segments).
    fn build_xdb_v4(path: &Path, rows: &[([u8; 4], [u8; 4], &str)]) {
        let mut hdr = vec![0u8; HEADER_LEN];
        hdr[0..2].copy_from_slice(&3u16.to_le_bytes()); // version = 3
        hdr[4..8].copy_from_slice(&1_700_000_000u32.to_le_bytes()); // created_at
        hdr[16..18].copy_from_slice(&4u16.to_le_bytes()); // ip_version = 4

        let vec_len = 65536 * xdb::VEC_ENTRY_SIZE;
        let data_base = HEADER_LEN + vec_len;

        let mut data_blob: Vec<u8> = Vec::new();
        let mut buckets: HashMap<usize, Vec<(u32, u32, u16, u32)>> = HashMap::new();

        for (s, e, region) in rows {
            let d_ptr = (data_base + data_blob.len()) as u32;
            let reg_bytes = region.as_bytes();
            data_blob.extend_from_slice(reg_bytes);

            let bk = (s[0] as usize) * 256 + (s[1] as usize);
            buckets.entry(bk).or_default().push((
                u32::from_be_bytes(*s),
                u32::from_be_bytes(*e),
                reg_bytes.len() as u16,
                d_ptr,
            ));
        }

        let mut vec_buf = vec![0u8; vec_len];
        let mut seg_blob: Vec<u8> = Vec::new();
        let seg_base = data_base + data_blob.len();

        for (bk, mut list) in buckets {
            list.sort_by_key(|it| it.0);
            let s_ptr = (seg_base + seg_blob.len()) as u32;
            for (s_u32, e_u32, d_len, d_ptr) in list {
                seg_blob.extend_from_slice(&s_u32.to_le_bytes());
                seg_blob.extend_from_slice(&e_u32.to_le_bytes());
                seg_blob.extend_from_slice(&d_len.to_le_bytes());
                seg_blob.extend_from_slice(&d_ptr.to_le_bytes());
            }
            let e_ptr = (seg_base + seg_blob.len() - xdb::SEG_SIZE_V4) as u32;
            let off = bk * xdb::VEC_ENTRY_SIZE;
            vec_buf[off..off + 4].copy_from_slice(&s_ptr.to_le_bytes());
            vec_buf[off + 4..off + 8].copy_from_slice(&e_ptr.to_le_bytes());
        }

        let mut fh = File::create(path).unwrap();
        fh.write_all(&hdr).unwrap();
        fh.write_all(&vec_buf).unwrap();
        fh.write_all(&data_blob).unwrap();
        fh.write_all(&seg_blob).unwrap();
    }

    /// Build a synthetic ip2region v3 IPv6 `.xdb` fixture (38-byte BE segments).
    fn build_xdb_v6(path: &Path, rows: &[(Ipv6Addr, Ipv6Addr, &str)]) {
        let mut hdr = vec![0u8; HEADER_LEN];
        hdr[0..2].copy_from_slice(&3u16.to_le_bytes()); // version = 3
        hdr[4..8].copy_from_slice(&1_700_000_000u32.to_le_bytes()); // created_at
        hdr[16..18].copy_from_slice(&6u16.to_le_bytes()); // ip_version = 6

        let vec_len = 65536 * xdb::VEC_ENTRY_SIZE;
        let data_base = HEADER_LEN + vec_len;

        type V6BucketEntry = ([u8; 16], [u8; 16], u16, u32);
        let mut data_blob: Vec<u8> = Vec::new();
        let mut buckets: HashMap<usize, Vec<V6BucketEntry>> = HashMap::new();

        for (s, e, region) in rows {
            let d_ptr = (data_base + data_blob.len()) as u32;
            let reg_bytes = region.as_bytes();
            data_blob.extend_from_slice(reg_bytes);

            let sb = s.octets();
            let eb = e.octets();
            let bk = (sb[0] as usize) * 256 + (sb[1] as usize);
            buckets
                .entry(bk)
                .or_default()
                .push((sb, eb, reg_bytes.len() as u16, d_ptr));
        }

        let mut vec_buf = vec![0u8; vec_len];
        let mut seg_blob: Vec<u8> = Vec::new();
        let seg_base = data_base + data_blob.len();

        for (bk, mut list) in buckets {
            list.sort_by_key(|it| it.0);
            let s_ptr = (seg_base + seg_blob.len()) as u32;
            for (sb, eb, d_len, d_ptr) in list {
                seg_blob.extend_from_slice(&sb);
                seg_blob.extend_from_slice(&eb);
                seg_blob.extend_from_slice(&d_len.to_le_bytes());
                seg_blob.extend_from_slice(&d_ptr.to_le_bytes());
            }
            let e_ptr = (seg_base + seg_blob.len() - xdb::SEG_SIZE_V6) as u32;
            let off = bk * xdb::VEC_ENTRY_SIZE;
            vec_buf[off..off + 4].copy_from_slice(&s_ptr.to_le_bytes());
            vec_buf[off + 4..off + 8].copy_from_slice(&e_ptr.to_le_bytes());
        }

        let mut fh = File::create(path).unwrap();
        fh.write_all(&hdr).unwrap();
        fh.write_all(&vec_buf).unwrap();
        fh.write_all(&data_blob).unwrap();
        fh.write_all(&seg_blob).unwrap();
    }

    #[test]
    fn inspect_lookup_private_skip_and_short_dedup() {
        let dir = make_temp_dir("lookup");
        let v4_path = dir.join("ip2region_v4.xdb");
        let v6_path = dir.join("ip2region_v6.xdb");
        let bad_path = dir.join("garbage.xdb");

        build_xdb_v4(
            &v4_path,
            &[
                ([1, 2, 3, 4], [1, 2, 3, 4], "中国|上海|上海|电信|CN"),
                ([1, 2, 3, 5], [1, 2, 3, 5], "中国|香港|香港|Cloudflare|HK"),
                ([8, 8, 8, 8], [8, 8, 8, 8], "美国|0|0|0|US"),
            ],
        );
        let v6_target: Ipv6Addr = "240e:1234::1".parse().unwrap();
        build_xdb_v6(
            &v6_path,
            &[(v6_target, v6_target, "中国|广东省|深圳市|电信|CN")],
        );
        fs::write(&bad_path, b"not-an-xdb-binary").unwrap();

        let i4 = inspect_xdb(&v4_path).expect("v4 header valid");
        assert!(i4.ok);
        assert_eq!(i4.version, 3);
        assert_eq!(i4.ip_version, 4);
        assert_eq!(i4.family, IpFamily::V4);

        let i6 = inspect_xdb(&v6_path).expect("v6 header valid");
        assert!(i6.ok);
        assert_eq!(i6.ip_version, 6);
        assert_eq!(i6.family, IpFamily::V6);

        assert!(inspect_xdb(&bad_path).is_err());

        let mgr = GeoIpManager::new(GeoIpConfig {
            cfg_file: dir.join("geoip.json"),
            managed_dir: dir.join("ipdb"),
            dl_status_file: dir.join("dl.json"),
            v4_candidates: vec![v4_path.clone()],
            v6_candidates: vec![v6_path.clone()],
            overlay_path: dir.clone(),
        });

        assert_eq!(
            mgr.lookup("1.2.3.4").as_deref(),
            Some("中国|上海|上海|电信|CN")
        );
        assert_eq!(
            mgr.lookup("240e:1234::1").as_deref(),
            Some("中国|广东省|深圳市|电信|CN")
        );
        assert_eq!(mgr.lookup("9.9.9.9"), None);
        assert_eq!(mgr.lookup("2001:4860::1"), None);

        // Private / loopback / ULA / link-local must be skipped
        assert_eq!(mgr.lookup("192.168.1.1"), None);
        assert_eq!(mgr.lookup("10.0.0.1"), None);
        assert_eq!(mgr.lookup("100.64.0.1"), None);
        assert_eq!(mgr.lookup("fe80::1%br-lan"), None);
        assert_eq!(mgr.lookup("fc00::1"), None);
        assert_eq!(mgr.lookup("::1"), None);
        assert!(is_private_v4(Ipv4Addr::new(172, 16, 0, 1)));
        assert!(is_private_v6("::ffff:192.168.1.1".parse().unwrap()));

        // Short formatting + deduplication
        assert_eq!(mgr.short("1.2.3.4"), "上海 · 电信");
        assert_eq!(mgr.short("1.2.3.5"), "香港 · Cloudflare");
        assert_eq!(mgr.short("8.8.8.8"), "美国");
        assert_eq!(mgr.short("240e:1234::1"), "广东 · 深圳 · 电信");
        assert_eq!(mgr.short("192.168.1.1"), "");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_first_status_contract_and_managed_precedence() {
        let dir = make_temp_dir("status");
        let mdir = dir.join("managed");
        let lucky_dir = dir.join("lucky.daji/ipdb");
        fs::create_dir_all(&mdir).unwrap();
        fs::create_dir_all(&lucky_dir).unwrap();

        let ext_v4 = lucky_dir.join("ip2region_v4.xdb");
        let ext_v6 = lucky_dir.join("ip2region_v6.xdb");
        let mgd_v4 = mdir.join("ip2region_v4.xdb");

        build_xdb_v4(&ext_v4, &[([1, 1, 1, 1], [1, 1, 1, 1], "美国|0|0|Cloudflare|US")]);
        let v6_ip: Ipv6Addr = "240e:1234::1".parse().unwrap();
        build_xdb_v6(&ext_v6, &[(v6_ip, v6_ip, "中国|上海|上海|电信|CN")]);

        let mgr = GeoIpManager::new(GeoIpConfig {
            cfg_file: dir.join("geoip.json"),
            managed_dir: mdir.clone(),
            dl_status_file: dir.join("dl.json"),
            v4_candidates: vec![mgd_v4.clone(), ext_v4.clone()],
            v6_candidates: vec![mdir.join("ip2region_v6.xdb"), ext_v6.clone()],
            overlay_path: dir.clone(),
        });

        let st_ext = mgr.status();
        assert!(st_ext.success);
        assert!(st_ext.v4.active);
        assert_eq!(st_ext.v4.path, ext_v4.to_string_lossy());
        assert_eq!(st_ext.v4.source, "lucky");
        assert!(st_ext.v6.active);
        assert_eq!(st_ext.v6.source, "lucky");
        assert_eq!(st_ext.presets.len(), 2);
        assert!(!st_ext.presets[0].installed);
        assert_eq!(st_ext.local_found.len(), 2);
        assert!(st_ext.overlay_free_kb > 0);

        // Once managed DB appears, local-first precedence selects managed_dir
        build_xdb_v4(&mgd_v4, &[([1, 2, 3, 4], [1, 2, 3, 4], "中国|上海|上海|电信|CN")]);
        mgr.close_all();
        let st_mgd = mgr.status();
        assert!(st_mgd.v4.active);
        assert_eq!(st_mgd.v4.path, mgd_v4.to_string_lossy());
        assert_eq!(st_mgd.v4.source, "managed");
        assert!(st_mgd.presets[0].installed);
        assert!(st_mgd.presets[0].active);

        // Explicit custom path in /etc/zora/geoip.json takes precedence (read-only)
        let cfg_json = serde_json::json!({
            "v4_path": ext_v4.to_string_lossy(),
            "v6_path": ""
        });
        fs::write(dir.join("geoip.json"), cfg_json.to_string()).unwrap();
        mgr.close_all();
        let st_cust = mgr.status();
        assert_eq!(st_cust.v4.path, ext_v4.to_string_lossy());
        assert_eq!(st_cust.v4.source, "custom");
        assert_eq!(st_cust.config.v4_path, ext_v4.to_string_lossy());

        // Verify JSON serialization matches geoipstatus schema keys
        let val = serde_json::to_value(&st_cust).unwrap();
        assert_eq!(val["success"], serde_json::Value::Bool(true));
        assert!(val["presets"].is_array());
        assert!(val["local_found"].is_array());
        assert!(val["overlay_free_kb"].is_u64());

        let _ = fs::remove_dir_all(&dir);
    }
}

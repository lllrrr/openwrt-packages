//! `zora-core`: Complete M3 166-RPC dispatcher (68 read-only + 88 write + 10 internal schedulers),
//! parameter compatibility layer, stat-keyed JSON file cache, crash-safe WAL, pure-Rust Netlink,
//! declarative nftables/dnsmasq reconciliation, and pooled Honk HTTP/1.1 client.

pub mod app_ledger;
pub mod app_quotas;
pub(crate) mod autodirect_l1;
pub(crate) mod ctnetlink_bridge;
pub(crate) mod device_id_bridge;
pub mod dns_fallback;
pub mod history_db;
pub mod honk;
pub(crate) mod logs_bridge;
pub(crate) mod module_broker;
pub(crate) mod module_download;
pub mod netlink;
pub mod nft_batch;
pub mod ops;
pub mod params;
pub mod realip;
pub mod ringlog;
pub mod rpc;
pub mod rpc_appid;
pub mod rpc_policy;
pub mod rpc_security;
pub mod rpc_system;
pub mod rpc_telemetry;
pub mod rpc_write_apps_feeds;
pub mod rpc_write_config;
pub mod rpc_write_firewall;
pub mod rpc_write_notify;
pub mod rpc_write_proxy_wg;
pub mod rpc_write_qos_domains;
pub mod schedule;
pub mod scheduler;
pub mod snapshot;
pub mod state;
pub mod tc_limit;
pub mod timeslice;
pub(crate) mod tunnel_ingress;
pub(crate) mod ustar;
pub mod wal;
pub mod write_util;

pub use ringlog::{DnsLogEntry, FlowLogEntry, PersistentRingLog};
pub use rpc::{ZoraConfig, ZoraDispatcher};
pub use scheduler::spawn_background_schedulers;
pub use snapshot::{SnapshotHub, SNAPSHOT_TTL};
pub use state::{MemoryCredibility, HARD_MEMORY_LIMIT_KB, SOFT_MEMORY_LIMIT_KB};
pub use wal::{WalConfig, WalStatus, WalStore};

use serde_json::{json, Map, Value};
use zora_ubus::{BlobMsgType, MethodSpec};

/// Hard-blocked internal-only RPCs that must NEVER be exposed over the external API.
pub const INTERNAL_ONLY_RPCS: &[&str] = &[
    "tick",
    "honkpoll",
    "qosrefresh",
    "wanpulsesample",
    "ouienrich",
    "feedrefreshdue",
    "ensure_dnsmasq",
    "exportfile",
    "logevent",
    "probe",
];

/// All 18 strictly read-only M1 RPCs implemented by `zorad`.
pub const M1_READ_ONLY_RPCS: &[&str] = &[
    "status",
    "capabilities",
    "syshealth",
    "ipv6get",
    "trafficlive",
    "liveflows",
    "proxymap",
    "modules_snapshot",
    "devicetimeline",
    "dashboard",
    "selfcheck",
    "feedlist",
    "feedpresets",
    "geoipstatus",
    "wgget",
    "tunnelsget",
    "list",
    "ebpfstats",
];

/// All 50 strictly read-only M2 RPCs implemented across the 6 modular M2 files.
pub const M2_READ_ONLY_RPCS: &[&str] = &[
    // Telemetry (9) — rpc_telemetry.rs / timeslice.rs
    "trafficseries",
    "trend",
    "devicetraffic",
    "wanpulse",
    "wanpulseseries",
    "proxyledger",
    "flows",
    "flowlog",
    "snapshotslice",
    // AppID (5) — rpc_appid.rs
    "applist",
    "appstats",
    "appendpoints",
    "devapps",
    "siglist",
    // Security / DNS / Ingress (8) — rpc_security.rs
    "dnsradar",
    "dnslog",
    "domainhits",
    "domainlist",
    "ingressradar",
    "iplist",
    "blockaudit",
    "loglist",
    // Policy / QoS / Access (15) — rpc_policy.rs / app_quotas.rs
    "grouplist",
    "policylist",
    "schedlist",
    "appquotalist",
    "portlist",
    "portpresets",
    "qoslist",
    "gameqosget",
    "tagview",
    "wllist",
    "knownlist",
    "proxylist",
    "autoget",
    "autodirectview",
    "autodirectstatus",
    // System / Storage / STUN / Update (15) — rpc_system.rs
    "storagestatus",
    "evloglist",
    "prefsget",
    "featuresget",
    "customiconsget",
    "iconsearch",
    "notifyget",
    "alertcfgget",
    "dailyreportpreview",
    "exportconfig",
    "adguardstatus",
    "stuncheck",
    "updatecheck",
    "updatestatus",
    "wallpaperget",
    // Module Broker & Ops Diagnostics (6)
    "module_list",
    "module_status",
    "module_read",
    "doctor",
    "backuplist",
    "tokenlist",
];

/// All 88 M3 write/mutating RPCs (matching `root/usr/share/rpcd/acl.d/zora-core.json`).
/// Classified as write methods (`is_write_method == true`); exposed over ubus and the external
/// API (requiring `TokenScope::Admin`) unless the daemon is started with `--read-only`.
pub const KNOWN_WRITE_RPCS: &[&str] = &[
    "block",
    "unblock",
    "unblock_all",
    "rename",
    "deviceiconset",
    "customiconset",
    "ipadd",
    "ipdel",
    "ipflush",
    "sync",
    "scan",
    "autoset",
    "schedadd",
    "schedset",
    "scheddel",
    "schedtoggle",
    "schedeval",
    "appgroupset",
    "appgroupdel",
    "appquotaset",
    "appquotadel",
    "appquotabonus",
    "policyadd",
    "policyset",
    "policydel",
    "notifyadd",
    "notifydel",
    "notifytoggle",
    "notifyevents",
    "notifychannelset",
    "notifytest",
    "gameqosset",
    "expire",
    "groupadd",
    "groupdel",
    "groupset",
    "groupruleadd",
    "groupruledel",
    "curfew",
    "curfewsnooze",
    "portadd",
    "portdel",
    "porttoggle",
    "wladd",
    "wldel",
    "panic",
    "ipv6set",
    "porttemplate",
    "feedadd",
    "feeddel",
    "feedrefresh",
    "feedset",
    "importconfig",
    "knownadd",
    "proxyadd",
    "proxydel",
    "domainadd",
    "domaindel",
    "domainallow",
    "domainallowdel",
    "domaintoggle",
    "appdel",
    "qosadd",
    "qosdel",
    "sigadd",
    "sigdel",
    "sigrestore",
    "domaintogglelog",
    "importfile",
    "fix",
    "wgadd",
    "wgdel",
    "wgservice",
    "wgset",
    "wgpeerips",
    "wgrename",
    "limitset",
    "limitdel",
    "trafficreset",
    "alertcfgset",
    "dailyreporttest",
    "prefsset",
    "appseed",
    "proxybudgetset",
    "proxyselect",
    "autodirectact",
    "updateapply",
    "wallpaperrefresh",
    "evlogclear",
    "evlogdebug",
    "proxyledgerprune",
    "storageclean",
    "storagepolicyset",
    "wallpaperupload",
    "domainpause",
    "featuresset",
    "geoipset",
    "geoipdownload",
    "geoipdel",
    // Module Broker, Device Identity & Backup/Restore (9)
    "module_write",
    "module_manage",
    "devicemerge",
    "devicemergeundo",
    "devicepinmode",
    "deviceforget",
    "backupcreate",
    "backuprestore",
    "backupdelete",
    "tokencreate",
    "tokenrevoke",
];

/// Returns `true` if `method` is in the hard-blocked internal-only list.
pub fn is_internal_only_rpc(method: &str) -> bool {
    INTERNAL_ONLY_RPCS.contains(&method)
}

/// Returns `true` if `method` is one of the 18 M1 read-only RPCs.
pub fn is_m1_rpc(method: &str) -> bool {
    M1_READ_ONLY_RPCS.contains(&method)
}

/// Returns `true` if `method` is one of the 50 M2 read-only RPCs.
pub fn is_m2_rpc(method: &str) -> bool {
    M2_READ_ONLY_RPCS.contains(&method)
}

/// Returns `true` if `method` is one of the 68 read-only RPCs (18 M1 + 50 M2).
pub fn is_read_only_rpc(method: &str) -> bool {
    is_m1_rpc(method) || is_m2_rpc(method)
}

/// External API allowlist + hard blocklist.
/// Always returns `false` for all 10 `INTERNAL_ONLY_RPCS`, and `true` for all 156 external
/// RPCs (68 read-only + 88 admin write). `zora-api` enforces `TokenScope::Admin` whenever
/// `is_write_method(method)` returns `true`.
pub fn is_allowed_external(method: &str) -> bool {
    if is_internal_only_rpc(method) {
        return false;
    }
    is_read_only_rpc(method) || KNOWN_WRITE_RPCS.contains(&method)
}

/// Read/write RPC classification.
/// All 68 M1+M2 read-only RPCs return `false`; known M3 mutating RPCs return `true`.
pub fn is_write_method(method: &str) -> bool {
    if is_read_only_rpc(method) {
        return false;
    }
    KNOWN_WRITE_RPCS.contains(&method)
}

/// Returns `MethodSpec` definitions for all 166 M3 ubus methods (68 read-only + 88 write +
/// 10 internal) with exact v3 `IDX.RPC_SCHEMA` parameter names and types.
pub fn ubus_method_specs() -> Vec<MethodSpec> {
    let s = |name: &str| (name.to_string(), BlobMsgType::String);
    vec![
        // M1 Read-Only Core (18)
        MethodSpec::new("status", vec![]),
        MethodSpec::new("capabilities", vec![]),
        MethodSpec::new("syshealth", vec![]),
        MethodSpec::new("ipv6get", vec![]),
        MethodSpec::new(
            "trafficlive",
            vec![
                s("range"),
                s("day"),
                s("start_at"),
                s("end_at"),
                s("start_ts"),
                s("end_ts"),
                s("want_1s"),
            ],
        ),
        MethodSpec::new("liveflows", vec![s("limit"), s("mode"), s("ip"), s("proto")]),
        MethodSpec::new("proxymap", vec![]),
        MethodSpec::new("modules_snapshot", vec![s("wants")]),
        MethodSpec::new("devicetimeline", vec![]),
        MethodSpec::new("dashboard", vec![]),
        MethodSpec::new("selfcheck", vec![]),
        MethodSpec::new("feedlist", vec![]),
        MethodSpec::new("feedpresets", vec![]),
        MethodSpec::new("geoipstatus", vec![]),
        MethodSpec::new("wgget", vec![]),
        MethodSpec::new("tunnelsget", vec![]),
        MethodSpec::new("list", vec![s("probe")]),
        MethodSpec::new("ebpfstats", vec![]),
        // M2 Telemetry (9)
        MethodSpec::new(
            "trafficseries",
            vec![s("span"), s("start_ts"), s("end_ts"), s("max_points")],
        ),
        MethodSpec::new("trend", vec![]),
        MethodSpec::new("devicetraffic", vec![s("ip"), s("day")]),
        MethodSpec::new("wanpulse", vec![]),
        MethodSpec::new(
            "wanpulseseries",
            vec![s("span"), s("start_ts"), s("end_ts"), s("max_points")],
        ),
        MethodSpec::new("proxyledger", vec![s("range"), s("show_stale")]),
        MethodSpec::new("flows", vec![]),
        MethodSpec::new("snapshotslice", vec![s("ts"), s("window_sec")]),
        MethodSpec::new(
            "flowlog",
            vec![
                s("q"),
                s("client"),
                s("mode"),
                s("app"),
                s("offset"),
                s("limit"),
                s("proto"),
            ],
        ),
        // M2 AppID (5)
        MethodSpec::new("applist", vec![]),
        MethodSpec::new("appstats", vec![s("range"), s("start"), s("end"), s("detail")]),
        MethodSpec::new("appendpoints", vec![s("app"), s("ip"), s("mac")]),
        MethodSpec::new("devapps", vec![s("ip"), s("mac"), s("range")]),
        MethodSpec::new("siglist", vec![s("name")]),
        // M2 Security / DNS / Ingress (8)
        MethodSpec::new("dnsradar", vec![s("range")]),
        MethodSpec::new(
            "dnslog",
            vec![
                s("q"),
                s("client"),
                s("status"),
                s("qtype"),
                s("offset"),
                s("limit"),
            ],
        ),
        MethodSpec::new("domainhits", vec![s("limit"), s("range")]),
        MethodSpec::new("domainlist", vec![s("q"), s("limit")]),
        MethodSpec::new("ingressradar", vec![]),
        MethodSpec::new("iplist", vec![s("limit"), s("cat")]),
        MethodSpec::new("blockaudit", vec![s("limit")]),
        MethodSpec::new("loglist", vec![s("limit")]),
        // M2 Policy / QoS / Access (14)
        MethodSpec::new("grouplist", vec![]),
        MethodSpec::new("policylist", vec![]),
        MethodSpec::new("schedlist", vec![]),
        MethodSpec::new("appquotalist", vec![]),
        MethodSpec::new("portlist", vec![]),
        MethodSpec::new("portpresets", vec![]),
        MethodSpec::new("qoslist", vec![]),
        MethodSpec::new("gameqosget", vec![]),
        MethodSpec::new("tagview", vec![]),
        MethodSpec::new("wllist", vec![]),
        MethodSpec::new("knownlist", vec![]),
        MethodSpec::new("proxylist", vec![]),
        MethodSpec::new("autoget", vec![]),
        MethodSpec::new("autodirectview", vec![]),
        MethodSpec::new("autodirectstatus", vec![]),
        // M2 System / Storage / STUN / Update (15)
        MethodSpec::new("storagestatus", vec![]),
        MethodSpec::new("evloglist", vec![s("level"), s("source"), s("q"), s("limit")]),
        MethodSpec::new("prefsget", vec![]),
        MethodSpec::new("featuresget", vec![]),
        MethodSpec::new("customiconsget", vec![]),
        MethodSpec::new("iconsearch", vec![s("q"), s("limit")]),
        MethodSpec::new("notifyget", vec![]),
        MethodSpec::new("alertcfgget", vec![]),
        MethodSpec::new("dailyreportpreview", vec![s("report_opts")]),
        MethodSpec::new("exportconfig", vec![]),
        MethodSpec::new("adguardstatus", vec![]),
        MethodSpec::new("stuncheck", vec![]),
        MethodSpec::new("updatecheck", vec![s("force")]),
        MethodSpec::new("updatestatus", vec![]),
        MethodSpec::new("wallpaperget", vec![]),
        // M3A Config / Storage / Logs / Wallpaper / Update Writes (16)
        MethodSpec::new("prefsset", vec![s("payload")]),
        MethodSpec::new("featuresset", vec![s("payload")]),
        MethodSpec::new(
            "customiconset",
            vec![s("key"), s("label"), s("bg"), s("stroke"), s("body"), s("vb")],
        ),
        MethodSpec::new("deviceiconset", vec![s("mac"), s("icon")]),
        MethodSpec::new("rename", vec![s("mac"), s("name")]),
        MethodSpec::new("knownadd", vec![s("mac")]),
        MethodSpec::new("evlogclear", vec![]),
        MethodSpec::new("evlogdebug", vec![s("enabled")]),
        MethodSpec::new("storageclean", vec![s("target"), s("confirm")]),
        MethodSpec::new("storagepolicyset", vec![s("payload")]),
        MethodSpec::new("importconfig", vec![s("payload")]),
        MethodSpec::new("importfile", vec![s("name")]),
        MethodSpec::new("wallpaperrefresh", vec![s("force")]),
        MethodSpec::new(
            "wallpaperupload",
            vec![
                s("action"),
                s("data"),
                ("seq".to_string(), BlobMsgType::Int32),
            ],
        ),
        MethodSpec::new("updateapply", vec![s("version")]),
        MethodSpec::new("trafficreset", vec![]),
        // M3A Notify / Alerts / Auto-Ban / Trusted Proxies Writes (11)
        MethodSpec::new(
            "notifyadd",
            vec![s("type_"), s("name"), s("url"), s("token"), s("chat")],
        ),
        MethodSpec::new("notifydel", vec![s("id")]),
        MethodSpec::new("notifytoggle", vec![s("id"), s("enabled")]),
        MethodSpec::new("notifyevents", vec![s("events")]),
        MethodSpec::new("notifychannelset", vec![s("id"), s("events")]),
        MethodSpec::new("notifytest", vec![s("id")]),
        MethodSpec::new(
            "alertcfgset",
            vec![
                s("report_hour"),
                s("report_top"),
                s("ct_pct"),
                s("mem_avail_mb"),
                s("oom_enabled"),
                s("sys_cooldown_min"),
                s("qos_check_down"),
                s("qos_rt_drop_min"),
                s("qos_cooldown_min"),
                s("report_opts"),
            ],
        ),
        MethodSpec::new("dailyreporttest", vec![]),
        MethodSpec::new(
            "autoset",
            vec![
                s("enabled"),
                s("threshold"),
                s("window"),
                s("ttl"),
                s("ssh_password"),
                s("ssh_user"),
                s("web_auth"),
            ],
        ),
        MethodSpec::new("proxyadd", vec![s("ip")]),
        MethodSpec::new("proxydel", vec![s("ip")]),
        // M3A Proxy / WireGuard / GeoIP / Scan Writes (14)
        MethodSpec::new("proxyselect", vec![s("group"), s("node")]),
        MethodSpec::new("proxybudgetset", vec![s("payload")]),
        MethodSpec::new("proxyledgerprune", vec![s("mode")]),
        MethodSpec::new("autodirectact", vec![s("action"), s("target"), s("group")]),
        MethodSpec::new("wgadd", vec![s("name")]),
        MethodSpec::new("wgdel", vec![s("pubkey")]),
        MethodSpec::new("wgpeerips", vec![s("pubkey"), s("allowed_ips")]),
        MethodSpec::new("wgrename", vec![s("pubkey"), s("name")]),
        MethodSpec::new("wgset", vec![s("listen_port"), s("address"), s("mtu")]),
        MethodSpec::new("wgservice", vec![s("action")]),
        MethodSpec::new("geoipset", vec![s("payload")]),
        MethodSpec::new("geoipdownload", vec![s("id"), s("url")]),
        MethodSpec::new("geoipdel", vec![s("target")]),
        MethodSpec::new("scan", vec![]),
        // M3A Apps / Feeds / Selfcheck Fix Writes (10)
        MethodSpec::new("appdel", vec![s("id"), s("confirm")]),
        MethodSpec::new("appseed", vec![]),
        MethodSpec::new(
            "sigadd",
            vec![s("name"), s("proto"), s("dport"), s("host"), s("ip")],
        ),
        MethodSpec::new("sigdel", vec![s("name"), s("idx")]),
        MethodSpec::new("sigrestore", vec![s("name")]),
        MethodSpec::new(
            "feedadd",
            vec![s("name"), s("url"), s("interval"), s("kind"), s("cls")],
        ),
        MethodSpec::new("feeddel", vec![s("id")]),
        MethodSpec::new("feedset", vec![s("id"), s("interval")]),
        MethodSpec::new("feedrefresh", vec![s("id")]),
        MethodSpec::new("fix", vec![s("id")]),
        // M3B Firewall / Block / Groups / Curfew / Schedules / Ports / Sync Writes (24)
        MethodSpec::new(
            "block",
            vec![s("mac"), s("host"), s("ip"), s("source"), s("minutes")],
        ),
        MethodSpec::new("unblock", vec![s("mac")]),
        MethodSpec::new("unblock_all", vec![s("confirm")]),
        MethodSpec::new("expire", vec![]),
        MethodSpec::new("panic", vec![s("on_")]),
        MethodSpec::new("wladd", vec![s("mac")]),
        MethodSpec::new("wldel", vec![s("mac")]),
        MethodSpec::new(
            "groupadd",
            vec![
                s("name"),
                s("macs"),
                s("schedules"),
                s("policy"),
                s("extra"),
                s("lan_isolate_mode"),
            ],
        ),
        MethodSpec::new("groupdel", vec![s("id")]),
        MethodSpec::new(
            "groupruleadd",
            vec![
                s("group_id"),
                s("policy_id"),
                s("when"),
                s("schedule_id"),
                s("minutes"),
            ],
        ),
        MethodSpec::new("groupruledel", vec![s("group_id"), s("rule_id")]),
        MethodSpec::new(
            "groupset",
            vec![
                s("id"),
                s("name"),
                s("macs"),
                s("schedules"),
                s("policy"),
                s("extra"),
                s("lan_isolate_mode"),
            ],
        ),
        MethodSpec::new("curfew", vec![s("id"), s("minutes")]),
        MethodSpec::new("curfewsnooze", vec![s("id"), s("minutes")]),
        MethodSpec::new(
            "ipadd",
            vec![
                s("ip"),
                s("note"),
                s("source"),
                s("fast"),
                s("evidence"),
                s("minutes"),
            ],
        ),
        MethodSpec::new("ipdel", vec![s("ip")]),
        MethodSpec::new("ipflush", vec![s("confirm")]),
        MethodSpec::new(
            "policyadd",
            vec![s("policy"), s("name")],
        ),
        MethodSpec::new(
            "policyset",
            vec![s("id"), s("policy"), s("name")],
        ),
        MethodSpec::new("policydel", vec![s("id")]),
        MethodSpec::new(
            "schedadd",
            vec![
                s("mac"),
                s("days"),
                s("start"),
                s("stop"),
                s("name"),
                s("mode"),
                s("month_days"),
                s("start_at"),
                s("end_at"),
                s("actions"),
                s("policy_ids"),
            ],
        ),
        MethodSpec::new("scheddel", vec![s("id")]),
        MethodSpec::new(
            "schedset",
            vec![
                s("id"),
                s("days"),
                s("start"),
                s("stop"),
                s("name"),
                s("mode"),
                s("month_days"),
                s("start_at"),
                s("end_at"),
                s("actions"),
                s("policy_ids"),
            ],
        ),
        MethodSpec::new("schedtoggle", vec![s("id"), s("enabled")]),
        MethodSpec::new("schedeval", vec![]),
        MethodSpec::new("appgroupset", vec![s("id"), s("name"), s("apps")]),
        MethodSpec::new("appgroupdel", vec![s("id")]),
        MethodSpec::new(
            "appquotaset",
            vec![
                s("id"),
                s("name"),
                s("enabled"),
                s("target_type"),
                s("target"),
                s("app_groups"),
                s("apps"),
                s("daily_limit_min"),
                s("warn_pct"),
                s("action"),
                s("limit_kbps"),
                s("days"),
            ],
        ),
        MethodSpec::new("appquotadel", vec![s("id")]),
        MethodSpec::new("appquotabonus", vec![s("id"), s("add_min"), s("reset")]),
        MethodSpec::new(
            "portadd",
            vec![s("mac"), s("port"), s("proto"), s("note"), s("direction")],
        ),
        MethodSpec::new("portdel", vec![s("id")]),
        MethodSpec::new("porttoggle", vec![s("id"), s("enabled")]),
        MethodSpec::new("porttemplate", vec![s("macs"), s("preset")]),
        MethodSpec::new("sync", vec![]),
        // M3B QoS / Limits / IPv6 / Dnsmasq Domain Writes (13)
        MethodSpec::new(
            "limitset",
            vec![
                s("ip"),
                s("mac"),
                s("up_mbps"),
                s("down_mbps"),
                s("ct_limit"),
                s("days"),
                s("start"),
                s("stop"),
                s("enabled"),
                s("note"),
            ],
        ),
        MethodSpec::new("limitdel", vec![s("ip")]),
        MethodSpec::new("qosadd", vec![s("ip"), s("app"), s("dscp"), s("schedule")]),
        MethodSpec::new("qosdel", vec![s("id")]),
        MethodSpec::new(
            "gameqosset",
            vec![
                s("enabled"),
                s("devices"),
                s("extra_ports"),
                s("interval"),
                s("dry_run"),
            ],
        ),
        MethodSpec::new("ipv6set", vec![s("on_")]),
        MethodSpec::new("domainadd", vec![s("name"), s("note")]),
        MethodSpec::new("domaindel", vec![s("name")]),
        MethodSpec::new("domainallow", vec![s("name"), s("note")]),
        MethodSpec::new("domainallowdel", vec![s("name")]),
        MethodSpec::new("domaintoggle", vec![s("on_")]),
        MethodSpec::new("domainpause", vec![s("seconds")]),
        MethodSpec::new("domaintogglelog", vec![s("on_")]),
        // Module Broker, Ops Diagnostics, Device Identity & Backup/Restore (11)
        MethodSpec::new("doctor", vec![]),
        MethodSpec::new("module_list", vec![]),
        MethodSpec::new("module_status", vec![s("id")]),
        MethodSpec::new("module_read", vec![s("id"), s("action"), s("params")]),
        MethodSpec::new("module_write", vec![s("id"), s("action"), s("params")]),
        MethodSpec::new("module_manage", vec![s("op"), s("id"), s("path")]),
        MethodSpec::new("devicemerge", vec![s("src_id"), s("dst_id")]),
        MethodSpec::new("devicemergeundo", vec![s("alias_key"), s("src_id")]),
        MethodSpec::new("devicepinmode", vec![s("id"), s("mode")]),
        MethodSpec::new(
            "deviceforget",
            vec![s("ip"), s("mac"), s("id"), s("device_id"), s("force")],
        ),
        MethodSpec::new("backupcreate", vec![s("kind")]),
        MethodSpec::new("backuprestore", vec![s("kind"), s("source")]),
        MethodSpec::new("backuplist", vec![]),
        MethodSpec::new("backupdelete", vec![s("file")]),
        MethodSpec::new("tokenlist", vec![]),
        MethodSpec::new("tokencreate", vec![s("label"), s("scope"), s("ttl_days")]),
        MethodSpec::new("tokenrevoke", vec![s("id")]),
        // Internal-Only Local ubus Methods (10 — NEVER exposed externally on :9530)
        MethodSpec::new("ensure_dnsmasq", vec![]),
        MethodSpec::new("exportfile", vec![]),
        MethodSpec::new("feedrefreshdue", vec![]),
        MethodSpec::new("honkpoll", vec![]),
        MethodSpec::new(
            "logevent",
            vec![
                s("epoch"),
                s("kind"),
                s("result"),
                s("ip"),
                s("user"),
                s("detail"),
            ],
        ),
        MethodSpec::new("ouienrich", vec![]),
        MethodSpec::new("probe", vec![]),
        MethodSpec::new("qosrefresh", vec![]),
        MethodSpec::new("tick", vec![]),
        MethodSpec::new("wanpulsesample", vec![]),
    ]
}

/// Build the JSON schema descriptor returned by `GET /api/v1/schema` (156 external RPCs;
/// all 10 internal-only RPCs are strictly omitted), reflecting whether the daemon is running
/// in `--read-only` mode.
pub fn rpc_schema_json_with_mode(read_only: bool) -> Value {
    let mut methods = Map::new();
    for spec in ubus_method_specs() {
        if is_internal_only_rpc(&spec.name) {
            continue;
        }
        let mut params = Map::new();
        for (pname, ptype) in spec.params {
            let tname = match ptype {
                BlobMsgType::String => "string",
                BlobMsgType::Int32 | BlobMsgType::Int64 | BlobMsgType::Int16 => "integer",
                BlobMsgType::Int8 => "boolean",
                BlobMsgType::Double => "number",
                BlobMsgType::Array => "array",
                BlobMsgType::Table => "object",
                BlobMsgType::Unspec => "any",
            };
            params.insert(pname, Value::String(tname.to_string()));
        }
        methods.insert(
            spec.name.clone(),
            json!({
                "read_only": !is_write_method(&spec.name),
                "params": Value::Object(params),
            }),
        );
    }
    json!({
        "success": true,
        "engine": "zorad-v4",
        "milestone": "M3",
        "read_only": read_only,
        "read_only_count": M1_READ_ONLY_RPCS.len() + M2_READ_ONLY_RPCS.len(),
        "write_count": KNOWN_WRITE_RPCS.len(),
        "internal_count": INTERNAL_ONLY_RPCS.len(),
        "methods": Value::Object(methods),
    })
}

/// Build the JSON schema descriptor returned by `GET /api/v1/schema` with `read_only = false`.
pub fn rpc_schema_json() -> Value {
    rpc_schema_json_with_mode(false)
}

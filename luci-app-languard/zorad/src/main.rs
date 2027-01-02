use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::str::FromStr;
use std::sync::Arc;

use tokio::sync::watch;
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;
use zora_api::{
    ApiConfig, RpcDispatcher, TokenScope, TokenStore, DEFAULT_BIND_ADDR, DEFAULT_CONFIG_PATH,
    DEFAULT_TOKENS_PATH,
};
use zora_core::{ZoraConfig, ZoraDispatcher};
use zora_ebpf::{EbpfConfig, EbpfRuntime};
use zora_geoip::{GeoIpConfig, GeoIpManager, DEFAULT_V4_CANDIDATES, DEFAULT_V6_CANDIDATES};
use zora_ubus::{UbusHandler, UbusServer, DEFAULT_UBUS_SOCK};

const DEFAULT_UBUS_OBJECT: &str = "zora.v4";
const DEFAULT_STATE_DIR: &str = "/etc/zora";
const DEFAULT_TMP_DIR: &str = "/tmp";
const DEFAULT_WAL_DIR: &str = "/tmp/zora-v4-wal";
const DEFAULT_WAL_FLUSH_SECS: u64 = 120;
const OPENWRT_TZ_PATH: &str = "/etc/TZ";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const TOKIO_WORKER_THREADS: usize = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
struct ServeOptions {
    ubus_sock: String,
    ubus_object: String,
    http_bind: SocketAddr,
    web_dir: Option<PathBuf>,
    state_dir: PathBuf,
    tmp_dir: PathBuf,
    wal_dir: PathBuf,
    wal_flush_secs: u64,
    token_file: PathBuf,
    api_config: PathBuf,
    cors_origins: Vec<String>,
    no_ebpf: bool,
    ebpf_ifaces: Vec<String>,
    no_ubus: bool,
    no_http: bool,
    read_only: bool,
}

impl Default for ServeOptions {
    fn default() -> Self {
        Self {
            ubus_sock: DEFAULT_UBUS_SOCK.to_string(),
            ubus_object: DEFAULT_UBUS_OBJECT.to_string(),
            http_bind: DEFAULT_BIND_ADDR
                .parse()
                .expect("DEFAULT_BIND_ADDR must be valid SocketAddr"),
            web_dir: None,
            state_dir: PathBuf::from(DEFAULT_STATE_DIR),
            tmp_dir: PathBuf::from(DEFAULT_TMP_DIR),
            wal_dir: PathBuf::from(DEFAULT_WAL_DIR),
            wal_flush_secs: DEFAULT_WAL_FLUSH_SECS,
            token_file: PathBuf::from(DEFAULT_TOKENS_PATH),
            api_config: PathBuf::from(DEFAULT_CONFIG_PATH),
            cors_origins: Vec::new(),
            no_ebpf: false,
            ebpf_ifaces: Vec::new(),
            no_ubus: false,
            no_http: false,
            read_only: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TokenCommand {
    Create {
        name: String,
        scope: TokenScope,
        token_file: PathBuf,
        json: bool,
    },
    List {
        token_file: PathBuf,
        json: bool,
    },
    Revoke {
        id: String,
        token_file: PathBuf,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Command {
    Serve(Box<ServeOptions>),
    Token(TokenCommand),
    RealipPatch {
        target: PathBuf,
    },
    Doctor {
        state_dir: PathBuf,
        tmp_dir: PathBuf,
        json: bool,
    },
    Backup {
        out: PathBuf,
        state_dir: PathBuf,
        tmp_dir: PathBuf,
    },
    Restore {
        input: PathBuf,
        state_dir: PathBuf,
        tmp_dir: PathBuf,
        dry_run: bool,
    },
    DiagBundle {
        out: PathBuf,
        state_dir: PathBuf,
        tmp_dir: PathBuf,
    },
    Update {
        version: String,
        state_dir: PathBuf,
        tmp_dir: PathBuf,
        tarball_url: Option<String>,
        sha_url: Option<String>,
        dry_run: bool,
    },
    Version,
    Help,
}

fn help_text() -> &'static str {
    concat!(
        "zorad ",
        env!("CARGO_PKG_VERSION"),
        " - Zora v4 pure-Rust + CO-RE eBPF daemon\n\n",
        "USAGE:\n",
        "    zorad [serve] [OPTIONS]\n",
        "    zorad token <create|list|revoke> [OPTIONS]\n",
        "    zorad realip-patch [--target PATH]\n",
        "    zorad doctor [--state-dir DIR] [--tmp-dir DIR] [--json]\n",
        "    zorad backup <OUT.tar.gz> [--state-dir DIR] [--tmp-dir DIR]\n",
        "    zorad restore <IN.tar.gz> [--state-dir DIR] [--tmp-dir DIR] [--dry-run]\n",
        "    zorad diag-bundle <OUT.tar.gz> [--state-dir DIR] [--tmp-dir DIR]\n",
        "    zorad update <VERSION> [--tarball-url URL] [--sha-url URL] [--dry-run]\n",
        "    zorad --version | --help\n\n",
        "SERVE OPTIONS:\n",
        "    --ubus-sock PATH        ubusd Unix socket (default: /var/run/ubus/ubus.sock)\n",
        "    --ubus-object NAME      ubus object name (default: zora.v4)\n",
        "    --http-bind IP:PORT     HTTP/WS listen address (default: 127.0.0.1:9530)\n",
        "    --web-dir DIR           Optional static SPA directory to serve\n",
        "    --state-dir DIR         Persistent state directory (default: /etc/zora)\n",
        "    --tmp-dir DIR           Runtime tmpfs directory (default: /tmp)\n",
        "    --wal-dir PATH          Crash-safe Delta WAL directory (default: /tmp/zora-v4-wal)\n",
        "    --wal-flush-secs N      Periodic WAL flush interval in secs, 0=off (default: 120)\n",
        "    --token-file PATH       API token store path (default: /etc/zora/api_tokens.json)\n",
        "    --api-config PATH       API config path (default: /etc/zora/api_config.json)\n",
        "    --cors-origin ORIGIN    Allowed CORS/WS origin (repeatable)\n",
        "    --no-ebpf               Disable eBPF TCX loader (run in fallback mode)\n",
        "    --ebpf-ifaces CSV       Comma-separated interfaces for eBPF TCX attachment\n",
        "    --no-ubus               Disable ubus server transport\n",
        "    --no-http               Disable HTTP/WS API server transport\n",
        "    --read-only             Shadow mode: reject all write RPCs and disable background timers\n\n",
        "TOKEN COMMANDS:\n",
        "    zorad token create --name <NAME> [--scope readonly|admin] [--token-file PATH] [--json]\n",
        "    zorad token list [--token-file PATH] [--json]\n",
        "    zorad token revoke <ID> [--token-file PATH]\n\n",
        "REALIP PATCH COMMAND:\n",
        "    zorad realip-patch [--target PATH]   Patch LuCI dispatcher.uc for trusted-proxy client IPs\n"
    )
}

fn split_flag(arg: &str) -> (&str, Option<&str>) {
    match arg.split_once('=') {
        Some((k, v)) => (k, Some(v)),
        None => (arg, None),
    }
}

fn next_value<'a>(
    flag: &str,
    inline: Option<&'a str>,
    iter: &mut std::slice::Iter<'a, String>,
) -> Result<&'a str, String> {
    if let Some(v) = inline {
        return Ok(v);
    }
    iter.next()
        .map(String::as_str)
        .ok_or_else(|| format!("missing value for {flag}"))
}

fn parse_csv(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn parse_serve_args(args: &[String]) -> Result<Command, String> {
    let mut opts = ServeOptions::default();
    let mut iter = args.iter();

    while let Some(arg) = iter.next() {
        let (flag, inline) = split_flag(arg);
        match flag {
            "-h" | "--help" => return Ok(Command::Help),
            "-V" | "--version" => return Ok(Command::Version),
            "--ubus-sock" => {
                opts.ubus_sock = next_value(flag, inline, &mut iter)?.to_string();
            }
            "--ubus-object" => {
                let val = next_value(flag, inline, &mut iter)?;
                if val.trim().is_empty() {
                    return Err("--ubus-object cannot be empty".to_string());
                }
                opts.ubus_object = val.to_string();
            }
            "--http-bind" => {
                let val = next_value(flag, inline, &mut iter)?;
                opts.http_bind = val
                    .parse::<SocketAddr>()
                    .map_err(|e| format!("invalid --http-bind '{val}': {e}"))?;
            }
            "--web-dir" => {
                let val = next_value(flag, inline, &mut iter)?;
                opts.web_dir = if val.is_empty() {
                    None
                } else {
                    Some(PathBuf::from(val))
                };
            }
            "--state-dir" => {
                opts.state_dir = PathBuf::from(next_value(flag, inline, &mut iter)?);
            }
            "--tmp-dir" => {
                opts.tmp_dir = PathBuf::from(next_value(flag, inline, &mut iter)?);
            }
            "--wal-dir" => {
                opts.wal_dir = PathBuf::from(next_value(flag, inline, &mut iter)?);
            }
            "--wal-flush-secs" => {
                let val = next_value(flag, inline, &mut iter)?;
                opts.wal_flush_secs = val
                    .parse::<u64>()
                    .map_err(|e| format!("invalid --wal-flush-secs '{val}': {e}"))?;
            }
            "--token-file" => {
                opts.token_file = PathBuf::from(next_value(flag, inline, &mut iter)?);
            }
            "--api-config" => {
                opts.api_config = PathBuf::from(next_value(flag, inline, &mut iter)?);
            }
            "--cors-origin" => {
                let val = next_value(flag, inline, &mut iter)?;
                if !val.trim().is_empty() {
                    opts.cors_origins.push(val.trim().to_string());
                }
            }
            "--no-ebpf" => {
                if inline.is_some() {
                    return Err("--no-ebpf does not take a value".to_string());
                }
                opts.no_ebpf = true;
            }
            "--ebpf-ifaces" => {
                let val = next_value(flag, inline, &mut iter)?;
                opts.ebpf_ifaces = parse_csv(val);
            }
            "--no-ubus" => {
                if inline.is_some() {
                    return Err("--no-ubus does not take a value".to_string());
                }
                opts.no_ubus = true;
            }
            "--no-http" => {
                if inline.is_some() {
                    return Err("--no-http does not take a value".to_string());
                }
                opts.no_http = true;
            }
            "--read-only" => {
                if inline.is_some() {
                    return Err("--read-only does not take a value".to_string());
                }
                opts.read_only = true;
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }

    Ok(Command::Serve(Box::new(opts)))
}

fn parse_token_args(args: &[String]) -> Result<Command, String> {
    let Some(sub) = args.first().map(String::as_str) else {
        return Err("missing token subcommand (expected: create, list, revoke)".to_string());
    };
    let rest = &args[1..];
    match sub {
        "-h" | "--help" | "help" => Ok(Command::Help),
        "create" => {
            let mut name: Option<String> = None;
            let mut scope = TokenScope::Readonly;
            let mut token_file = PathBuf::from(DEFAULT_TOKENS_PATH);
            let mut json = false;
            let mut iter = rest.iter();

            while let Some(arg) = iter.next() {
                let (flag, inline) = split_flag(arg);
                match flag {
                    "-h" | "--help" => return Ok(Command::Help),
                    "--name" => {
                        name = Some(next_value(flag, inline, &mut iter)?.trim().to_string());
                    }
                    "--scope" => {
                        let val = next_value(flag, inline, &mut iter)?;
                        scope = TokenScope::from_str(val).map_err(|e| e.to_string())?;
                    }
                    "--token-file" => {
                        token_file = PathBuf::from(next_value(flag, inline, &mut iter)?);
                    }
                    "--json" => {
                        if inline.is_some() {
                            return Err("--json does not take a value".to_string());
                        }
                        json = true;
                    }
                    other => return Err(format!("unknown argument for 'token create': {other}")),
                }
            }

            let name = name
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing required --name <name> for 'token create'".to_string())?;

            Ok(Command::Token(TokenCommand::Create {
                name,
                scope,
                token_file,
                json,
            }))
        }
        "list" => {
            let mut token_file = PathBuf::from(DEFAULT_TOKENS_PATH);
            let mut json = false;
            let mut iter = rest.iter();

            while let Some(arg) = iter.next() {
                let (flag, inline) = split_flag(arg);
                match flag {
                    "-h" | "--help" => return Ok(Command::Help),
                    "--token-file" => {
                        token_file = PathBuf::from(next_value(flag, inline, &mut iter)?);
                    }
                    "--json" => {
                        if inline.is_some() {
                            return Err("--json does not take a value".to_string());
                        }
                        json = true;
                    }
                    other => return Err(format!("unknown argument for 'token list': {other}")),
                }
            }

            Ok(Command::Token(TokenCommand::List { token_file, json }))
        }
        "revoke" => {
            let mut id: Option<String> = None;
            let mut token_file = PathBuf::from(DEFAULT_TOKENS_PATH);
            let mut iter = rest.iter();

            while let Some(arg) = iter.next() {
                let (flag, inline) = split_flag(arg);
                match flag {
                    "-h" | "--help" => return Ok(Command::Help),
                    "--token-file" => {
                        token_file = PathBuf::from(next_value(flag, inline, &mut iter)?);
                    }
                    other if other.starts_with('-') => {
                        return Err(format!("unknown argument for 'token revoke': {other}"));
                    }
                    positional => {
                        if id.is_some() {
                            return Err(format!(
                                "unexpected extra positional argument for 'token revoke': {positional}"
                            ));
                        }
                        id = Some(positional.trim().to_string());
                    }
                }
            }

            let id = id
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing required <id> for 'token revoke'".to_string())?;

            Ok(Command::Token(TokenCommand::Revoke { id, token_file }))
        }
        other => Err(format!(
            "unknown token subcommand '{other}' (expected: create, list, revoke)"
        )),
    }
}

fn parse_realip_args(args: &[String]) -> Result<Command, String> {
    let mut target = PathBuf::from(zora_core::realip::DEFAULT_DISPATCHER_PATH);
    let mut iter = args.iter();

    while let Some(arg) = iter.next() {
        let (flag, inline) = split_flag(arg);
        match flag {
            "-h" | "--help" => return Ok(Command::Help),
            "--target" => {
                let val = next_value(flag, inline, &mut iter)?;
                if val.trim().is_empty() {
                    return Err("--target cannot be empty".to_string());
                }
                target = PathBuf::from(val);
            }
            other => {
                return Err(format!("unknown argument for 'realip-patch': {other}"));
            }
        }
    }

    Ok(Command::RealipPatch { target })
}

fn parse_doctor_args(args: &[String]) -> Result<Command, String> {
    let mut state_dir = PathBuf::from(DEFAULT_STATE_DIR);
    let mut tmp_dir = PathBuf::from(DEFAULT_TMP_DIR);
    let mut json = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let (flag, inline) = split_flag(arg);
        match flag {
            "-h" | "--help" => return Ok(Command::Help),
            "--json" => json = true,
            "--state-dir" => state_dir = PathBuf::from(next_value(flag, inline, &mut iter)?),
            "--tmp-dir" => tmp_dir = PathBuf::from(next_value(flag, inline, &mut iter)?),
            other => return Err(format!("unknown argument for 'doctor': {other}")),
        }
    }
    Ok(Command::Doctor {
        state_dir,
        tmp_dir,
        json,
    })
}

fn parse_archive_io_args(subcmd: &str, args: &[String]) -> Result<Command, String> {
    let mut target: Option<PathBuf> = None;
    let mut state_dir = PathBuf::from(DEFAULT_STATE_DIR);
    let mut tmp_dir = PathBuf::from(DEFAULT_TMP_DIR);
    let mut dry_run = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let (flag, inline) = split_flag(arg);
        match flag {
            "-h" | "--help" => return Ok(Command::Help),
            "--state-dir" => state_dir = PathBuf::from(next_value(flag, inline, &mut iter)?),
            "--tmp-dir" => tmp_dir = PathBuf::from(next_value(flag, inline, &mut iter)?),
            "--dry-run" if subcmd == "restore" => dry_run = true,
            other if !other.starts_with('-') && target.is_none() => {
                target = Some(PathBuf::from(other));
            }
            other => return Err(format!("unknown argument for '{subcmd}': {other}")),
        }
    }
    let path = target.ok_or_else(|| format!("'{subcmd}' requires an archive path argument"))?;
    match subcmd {
        "backup" => Ok(Command::Backup {
            out: path,
            state_dir,
            tmp_dir,
        }),
        "restore" => Ok(Command::Restore {
            input: path,
            state_dir,
            tmp_dir,
            dry_run,
        }),
        _ => Ok(Command::DiagBundle {
            out: path,
            state_dir,
            tmp_dir,
        }),
    }
}

fn parse_update_args(args: &[String]) -> Result<Command, String> {
    let mut version: Option<String> = None;
    let mut state_dir = PathBuf::from(DEFAULT_STATE_DIR);
    let mut tmp_dir = PathBuf::from(DEFAULT_TMP_DIR);
    let mut tarball_url: Option<String> = None;
    let mut sha_url: Option<String> = None;
    let mut dry_run = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let (flag, inline) = split_flag(arg);
        match flag {
            "-h" | "--help" => return Ok(Command::Help),
            "--state-dir" => state_dir = PathBuf::from(next_value(flag, inline, &mut iter)?),
            "--tmp-dir" => tmp_dir = PathBuf::from(next_value(flag, inline, &mut iter)?),
            "--tarball-url" => tarball_url = Some(next_value(flag, inline, &mut iter)?.to_string()),
            "--sha-url" => sha_url = Some(next_value(flag, inline, &mut iter)?.to_string()),
            "--dry-run" => dry_run = true,
            other if !other.starts_with('-') && version.is_none() => {
                version = Some(other.to_string());
            }
            other => return Err(format!("unknown argument for 'update': {other}")),
        }
    }
    let ver = version.ok_or_else(|| "'update' requires a <version> argument".to_string())?;
    Ok(Command::Update {
        version: ver,
        state_dir,
        tmp_dir,
        tarball_url,
        sha_url,
        dry_run,
    })
}

fn parse_args(args: &[String]) -> Result<Command, String> {
    let Some(first) = args.first().map(String::as_str) else {
        return Ok(Command::Serve(Box::default()));
    };

    match first {
        "-h" | "--help" | "help" => Ok(Command::Help),
        "-V" | "--version" | "version" => Ok(Command::Version),
        "serve" => parse_serve_args(&args[1..]),
        "token" => parse_token_args(&args[1..]),
        "realip-patch" => parse_realip_args(&args[1..]),
        "doctor" => parse_doctor_args(&args[1..]),
        "backup" => parse_archive_io_args("backup", &args[1..]),
        "restore" => parse_archive_io_args("restore", &args[1..]),
        "diag-bundle" => parse_archive_io_args("diag-bundle", &args[1..]),
        "update" => parse_update_args(&args[1..]),
        other if other.starts_with('-') => parse_serve_args(args),
        other => Err(format!(
            "unknown subcommand '{other}' (expected: serve, token, realip-patch, doctor, backup, restore, diag-bundle, update, --version, --help)"
        )),
    }
}

fn run_realip_patch(target: &std::path::Path) -> Result<(), String> {
    match zora_core::realip::patch_dispatcher(target)? {
        zora_core::realip::RealIpPatchOutcome::AlreadyPatched => {
            println!("already patched");
        }
        zora_core::realip::RealIpPatchOutcome::Patched { call_sites } => {
            println!("patched, {call_sites} call sites");
        }
    }
    Ok(())
}

fn sha256_prefix(hex: &str) -> &str {
    hex.get(..12).unwrap_or(hex)
}

fn run_token_command(cmd: TokenCommand) -> Result<(), String> {
    match cmd {
        TokenCommand::Create {
            name,
            scope,
            token_file,
            json,
        } => {
            let created = TokenStore::create_token_in_file(&token_file, name, scope)
                .map_err(|e| format!("failed to create token: {e}"))?;
            if json {
                let doc = serde_json::json!({
                    "id": created.record.id,
                    "name": created.record.name,
                    "scope": created.record.scope.as_str(),
                    "created_at": created.record.created_at,
                    "sha256_prefix": sha256_prefix(&created.record.sha256_hex),
                    "token_file": token_file.to_string_lossy(),
                    "token": created.raw_token,
                    "warning": "Store this token securely now. It will NEVER be shown again.",
                });
                let out = serde_json::to_string_pretty(&doc)
                    .map_err(|e| format!("failed to format JSON: {e}"))?;
                println!("{out}");
            } else {
                println!("Created API token (saved SHA-256 digest to {} with mode 0600):", token_file.display());
                println!("  ID:         {}", created.record.id);
                println!("  Name:       {}", created.record.name);
                println!("  Scope:      {}", created.record.scope);
                println!("  Created At: {}", created.record.created_at);
                println!("  SHA-256:    {}...", sha256_prefix(&created.record.sha256_hex));
                println!("  Token:      {}", created.raw_token);
                println!();
                println!("WARNING: Save this raw token now. It is never persisted to disk and will NOT be displayed again.");
            }
            Ok(())
        }
        TokenCommand::List { token_file, json } => {
            let records = TokenStore::list_tokens_in_file(&token_file)
                .map_err(|e| format!("failed to read tokens from {}: {e}", token_file.display()))?;
            if json {
                let items: Vec<serde_json::Value> = records
                    .iter()
                    .map(|r| {
                        serde_json::json!({
                            "id": r.id,
                            "name": r.name,
                            "scope": r.scope.as_str(),
                            "created_at": r.created_at,
                            "sha256_prefix": sha256_prefix(&r.sha256_hex),
                        })
                    })
                    .collect();
                let out = serde_json::to_string_pretty(&serde_json::json!({ "tokens": items }))
                    .map_err(|e| format!("failed to format JSON: {e}"))?;
                println!("{out}");
            } else if records.is_empty() {
                println!("No API tokens found in {}.", token_file.display());
            } else {
                println!(
                    "{:<22} {:<20} {:<10} {:<12} SHA256_PREFIX",
                    "ID", "NAME", "SCOPE", "CREATED_AT"
                );
                for r in records {
                    println!(
                        "{:<22} {:<20} {:<10} {:<12} {}...",
                        r.id,
                        r.name,
                        r.scope,
                        r.created_at,
                        sha256_prefix(&r.sha256_hex)
                    );
                }
            }
            Ok(())
        }
        TokenCommand::Revoke { id, token_file } => {
            let removed = TokenStore::revoke_token_in_file(&token_file, &id)
                .map_err(|e| format!("failed to revoke token '{id}': {e}"))?;
            if removed {
                println!("Revoked token '{id}' from {}.", token_file.display());
                Ok(())
            } else {
                Err(format!(
                    "token '{id}' not found in {}",
                    token_file.display()
                ))
            }
        }
    }
}

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(true)
        .try_init();
}

fn build_geoip_config(state_dir: &std::path::Path, tmp_dir: &std::path::Path) -> GeoIpConfig {
    let managed_dir = state_dir.join("ipdb");
    let mut v4_candidates = vec![
        managed_dir.join("ip2region_v4.xdb"),
        managed_dir.join("custom_v4.xdb"),
    ];
    for p in DEFAULT_V4_CANDIDATES {
        let pb = PathBuf::from(p);
        if !v4_candidates.contains(&pb) {
            v4_candidates.push(pb);
        }
    }

    let mut v6_candidates = vec![
        managed_dir.join("ip2region_v6.xdb"),
        managed_dir.join("custom_v6.xdb"),
    ];
    for p in DEFAULT_V6_CANDIDATES {
        let pb = PathBuf::from(p);
        if !v6_candidates.contains(&pb) {
            v6_candidates.push(pb);
        }
    }

    GeoIpConfig {
        cfg_file: state_dir.join("geoip.json"),
        managed_dir,
        dl_status_file: tmp_dir.join("zora-geoip-dl.json"),
        v4_candidates,
        v6_candidates,
        overlay_path: PathBuf::from("/overlay"),
    }
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut sigterm = match signal(SignalKind::terminate()) {
            Ok(s) => Some(s),
            Err(e) => {
                warn!(error = %e, "failed to install SIGTERM handler; falling back to Ctrl-C only");
                None
            }
        };
        tokio::select! {
            res = tokio::signal::ctrl_c() => {
                match res {
                    Ok(()) => info!("received SIGINT, shutting down zorad"),
                    Err(e) => warn!(error = %e, "SIGINT listener failed"),
                }
            }
            _ = async {
                if let Some(ref mut s) = sigterm {
                    s.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                info!("received SIGTERM, shutting down zorad");
            }
        }
    }

    #[cfg(not(unix))]
    {
        match tokio::signal::ctrl_c().await {
            Ok(()) => info!("received Ctrl-C, shutting down zorad"),
            Err(e) => warn!(error = %e, "Ctrl-C listener failed"),
        }
    }
}

async fn wait_watch_true(mut rx: watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            break;
        }
    }
}

async fn run_serve(opts: ServeOptions) -> Result<(), String> {
    init_tracing();
    apply_oom_score_adj_from_env();

    info!(
        version = VERSION,
        state_dir = %opts.state_dir.display(),
        tmp_dir = %opts.tmp_dir.display(),
        ubus_enabled = !opts.no_ubus,
        http_enabled = !opts.no_http,
        ebpf_enabled = !opts.no_ebpf,
        read_only = opts.read_only,
        "starting zorad"
    );

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let sig_tx = shutdown_tx.clone();
    let signal_task = tokio::spawn(async move {
        wait_for_shutdown_signal().await;
        let _ = sig_tx.send(true);
    });

    let geoip = Arc::new(GeoIpManager::new(build_geoip_config(
        &opts.state_dir,
        &opts.tmp_dir,
    )));

    let ebpf_cfg = EbpfConfig {
        enabled: !opts.no_ebpf,
        interfaces: opts.ebpf_ifaces.clone(),
        ..EbpfConfig::default()
    };
    let ebpf = Arc::new(EbpfRuntime::start(ebpf_cfg, shutdown_rx.clone()).await);
    if ebpf.is_active() {
        info!("zora-ebpf TCX observer active");
    } else if let Some(reason) = ebpf.degraded_reason() {
        info!(reason, "zora-ebpf running in fallback mode");
    }

    let zora_cfg = ZoraConfig {
        state_dir: opts.state_dir.clone(),
        tmp_dir: opts.tmp_dir.clone(),
        wal_dir: opts.wal_dir.clone(),
        wal_flush_secs: opts.wal_flush_secs,
        read_only: opts.read_only,
        ..ZoraConfig::default()
    };
    let dispatcher = Arc::new(
        ZoraDispatcher::new(zora_cfg, Arc::clone(&geoip), Arc::clone(&ebpf))
            .with_token_file(opts.token_file.clone()),
    );
    if !opts.read_only {
        let _ = dispatcher.cleanup_obsolete_legacy_cache();
    }

    let scheduler_handle = zora_core::spawn_background_schedulers(
        Arc::clone(&dispatcher),
        shutdown_rx.clone(),
    );

    let wal_handle = if opts.read_only {
        info!("--read-only enabled: periodic Delta WAL flush and memory watermark task disabled");
        None
    } else if opts.wal_flush_secs > 0 {
        let disp = Arc::clone(&dispatcher);
        let mut wal_shutdown = shutdown_rx.clone();
        let interval_secs = opts.wal_flush_secs;
        info!(
            wal_dir = %opts.wal_dir.display(),
            flush_secs = interval_secs,
            "starting periodic Delta WAL flush and memory watermark task"
        );
        Some(tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(interval_secs));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            ticker.tick().await;
            loop {
                tokio::select! {
                    changed = wal_shutdown.changed() => {
                        if changed.is_err() || *wal_shutdown.borrow() {
                            break;
                        }
                    }
                    _ = ticker.tick() => {
                        let flushed = disp.flush_wal_sync("periodic");
                        let cred = disp.enforce_memory_watermark();
                        if flushed > 0 || cred.pressure != "normal" {
                            info!(
                                flushed,
                                rss_kb = cred.rss_kb,
                                pressure = %cred.pressure,
                                "periodic WAL/watermark tick completed"
                            );
                        }
                    }
                }
            }
        }))
    } else {
        info!(
            wal_dir = %opts.wal_dir.display(),
            "periodic WAL flush timer disabled (--wal-flush-secs 0); shutdown flush remains active"
        );
        None
    };

    let ubus_handle = if opts.no_ubus {
        info!("ubus transport disabled (--no-ubus)");
        None
    } else {
        let sock = opts.ubus_sock.clone();
        let object = opts.ubus_object.clone();
        let methods = dispatcher.ubus_method_specs();
        let handler: Arc<dyn UbusHandler> = dispatcher.clone();
        let ubus_shutdown = shutdown_rx.clone();
        let tx_fail = shutdown_tx.clone();
        info!(sock = %sock, object = %object, methods = methods.len(), "starting zora-ubus transport");
        Some(tokio::spawn(async move {
            let res = UbusServer::serve(sock, object, methods, handler, ubus_shutdown).await;
            if let Err(ref e) = res {
                error!(error = %e, "zora-ubus exited with error");
                let _ = tx_fail.send(true);
            }
            res.map_err(|e| format!("zora-ubus failed: {e}"))
        }))
    };

    let http_handle = if opts.no_http {
        info!("HTTP/WS transport disabled (--no-http)");
        None
    } else {
        let api_cfg = ApiConfig {
            bind_addr: opts.http_bind,
            tokens_path: opts.token_file.clone(),
            config_path: opts.api_config.clone(),
            allowed_origins: opts.cors_origins.clone(),
            web_dir: opts.web_dir.clone(),
            ..ApiConfig::default()
        };
        let api_dispatcher: Arc<dyn RpcDispatcher> = dispatcher.clone();
        let http_shutdown = wait_watch_true(shutdown_rx.clone());
        let tx_fail = shutdown_tx.clone();
        info!(
            bind = %api_cfg.bind_addr,
            token_file = %api_cfg.tokens_path.display(),
            api_config = %api_cfg.config_path.display(),
            "starting zora-api transport"
        );
        let http_is_only_transport = ubus_handle.is_none();
        Some(tokio::spawn(async move {
            let res = zora_api::serve(api_cfg, api_dispatcher, http_shutdown).await;
            if let Err(ref e) = res {
                if http_is_only_transport {
                    error!(error = %e, "zora-api exited with error");
                    let _ = tx_fail.send(true);
                    return Err(format!("zora-api failed: {e}"));
                }
                // Keep primary zora-ubus (zora.core / LuCI) alive even if external HTTP :9530
                // fails to bind (e.g. copied zorad.conf IP/port conflict).
                error!(
                    error = %e,
                    "zora-api transport failed; keeping zora-ubus primary transport alive"
                );
            }
            Ok(())
        }))
    };

    if ubus_handle.is_none() && http_handle.is_none() {
        warn!("both ubus and HTTP transports are disabled; waiting for shutdown signal");
    }

    wait_watch_true(shutdown_rx).await;
    signal_task.abort();

    if let Some(handle) = wal_handle {
        let _ = handle.await;
    }
    let _ = scheduler_handle.await;

    if !opts.read_only {
        let wal_t0 = std::time::Instant::now();
        let wal_flushed = dispatcher.flush_wal_sync("shutdown");
        info!(
            flushed = wal_flushed,
            elapsed_ms = wal_t0.elapsed().as_millis() as u64,
            "completed synchronous shutdown WAL flush"
        );
    }

    let mut first_err: Option<String> = None;

    if let Some(handle) = ubus_handle {
        match handle.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                first_err.get_or_insert(e);
            }
            Err(e) => {
                first_err.get_or_insert(format!("zora-ubus task panicked: {e}"));
            }
        }
    }

    if let Some(handle) = http_handle {
        match handle.await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                first_err.get_or_insert(e);
            }
            Err(e) => {
                first_err.get_or_insert(format!("zora-api task panicked: {e}"));
            }
        }
    }

    dispatcher.shutdown_modules();
    drop(dispatcher);
    drop(ebpf);
    geoip.close_all();

    if let Some(err) = first_err {
        return Err(err);
    }

    info!("zorad shut down cleanly");
    Ok(())
}

/// Apply `ZORAD_OOM_SCORE_ADJ` (clamped `-1000..=1000`) to `/proc/self/oom_score_adj` on Linux
/// so OpenWrt 25.12 procd reliably sets OOM priority even when procd lacks `oom_score_adj`.
fn apply_oom_score_adj_from_env() {
    let Ok(raw) = std::env::var("ZORAD_OOM_SCORE_ADJ") else {
        return;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let Ok(parsed) = trimmed.parse::<i32>() else {
        warn!(value = trimmed, "ignoring invalid ZORAD_OOM_SCORE_ADJ");
        return;
    };
    let clamped = parsed.clamp(-1000, 1000);
    #[cfg(target_os = "linux")]
    {
        if let Err(e) = std::fs::write("/proc/self/oom_score_adj", format!("{clamped}\n")) {
            warn!(
                oom_score_adj = clamped,
                error = %e,
                "could not write /proc/self/oom_score_adj (non-root or restricted)"
            );
        } else {
            info!(oom_score_adj = clamped, "applied /proc/self/oom_score_adj");
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = clamped;
}

fn build_serve_runtime() -> std::io::Result<tokio::runtime::Runtime> {
    // Cap worker threads to keep RSS and thread-stack footprint small on 2 GB OpenWrt routers.
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(TOKIO_WORKER_THREADS)
        .enable_all()
        .build()
}

fn read_tz_file(path: &std::path::Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// OpenWrt writes a POSIX timezone string (e.g. `CST-8`) to `/etc/TZ` and often omits
/// `/etc/localtime`. Static musl `localtime_r` reads the `TZ` env var (not `/etc/TZ`), so
/// seed `TZ` from `/etc/TZ` at the start of `main()` while the process is still single-threaded.
fn init_openwrt_tz() {
    if std::env::var_os("TZ").is_none() {
        if let Some(tz) = read_tz_file(std::path::Path::new(OPENWRT_TZ_PATH)) {
            std::env::set_var("TZ", tz);
        }
    }
}

fn main() -> ExitCode {
    init_openwrt_tz();

    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = match parse_args(&args) {
        Ok(c) => c,
        Err(msg) => {
            eprintln!("error: {msg}\n");
            eprintln!("{}", help_text());
            return ExitCode::from(2);
        }
    };

    match cmd {
        Command::Version => {
            println!("zorad {VERSION}");
            ExitCode::SUCCESS
        }
        Command::Help => {
            print!("{}", help_text());
            ExitCode::SUCCESS
        }
        Command::Token(tcmd) => match run_token_command(tcmd) {
            Ok(()) => ExitCode::SUCCESS,
            Err(msg) => {
                eprintln!("error: {msg}");
                ExitCode::FAILURE
            }
        },
        Command::RealipPatch { target } => match run_realip_patch(&target) {
            Ok(()) => ExitCode::SUCCESS,
            Err(msg) => {
                eprintln!("{msg}");
                ExitCode::FAILURE
            }
        },
        Command::Doctor {
            state_dir,
            tmp_dir,
            json: as_json,
        } => {
            let report = zora_core::ops::run_doctor(&state_dir, &tmp_dir, None, None, None);
            let healthy = report
                .get("healthy")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_else(|_| report.to_string())
                );
            } else {
                println!(
                    "zorad doctor: {} (v{})",
                    report["status"].as_str().unwrap_or("unknown"),
                    VERSION
                );
                if let Some(arr) = report["checks"].as_array() {
                    for c in arr {
                        let ok = c["ok"].as_bool().unwrap_or(false);
                        let name = c["name"].as_str().unwrap_or("check");
                        let detail = c["detail"]
                            .as_str()
                            .or_else(|| c["engine"].as_str())
                            .or_else(|| c["storage_tier"].as_str())
                            .unwrap_or("");
                        println!("  [{}] {} {}", if ok { "OK" } else { "FAIL" }, name, detail);
                    }
                }
            }
            if healthy {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Command::Backup {
            out,
            state_dir,
            tmp_dir,
        } => match zora_core::ops::run_backup(&state_dir, &tmp_dir, &out) {
            Ok(res) => {
                println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                ExitCode::SUCCESS
            }
            Err(msg) => {
                eprintln!("error: {msg}");
                ExitCode::FAILURE
            }
        },
        Command::Restore {
            input,
            state_dir,
            tmp_dir,
            dry_run,
        } => match zora_core::ops::run_restore(&state_dir, &tmp_dir, &input, dry_run) {
            Ok(res) => {
                println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                ExitCode::SUCCESS
            }
            Err(msg) => {
                eprintln!("error: {msg}");
                ExitCode::FAILURE
            }
        },
        Command::DiagBundle {
            out,
            state_dir,
            tmp_dir,
        } => match zora_core::ops::run_diag_bundle(&state_dir, &tmp_dir, &out) {
            Ok(res) => {
                println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                ExitCode::SUCCESS
            }
            Err(msg) => {
                eprintln!("error: {msg}");
                ExitCode::FAILURE
            }
        },
        Command::Update {
            version,
            state_dir,
            tmp_dir,
            tarball_url,
            sha_url,
            dry_run,
        } => match zora_core::ops::run_update(
            &version,
            &state_dir,
            &tmp_dir,
            tarball_url.as_deref(),
            sha_url.as_deref(),
            dry_run,
        ) {
            Ok(res) => {
                println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                ExitCode::SUCCESS
            }
            Err(msg) => {
                eprintln!("error: {msg}");
                ExitCode::FAILURE
            }
        },
        Command::Serve(opts) => {
            let rt = match build_serve_runtime() {
                Ok(rt) => rt,
                Err(e) => {
                    eprintln!("error: failed to build tokio runtime: {e}");
                    return ExitCode::FAILURE;
                }
            };
            match rt.block_on(run_serve(*opts)) {
                Ok(()) => ExitCode::SUCCESS,
                Err(msg) => {
                    eprintln!("error: {msg}");
                    ExitCode::FAILURE
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sv(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn parse_default_and_explicit_serve_flags() {
        assert_eq!(
            parse_args(&sv(&[])).unwrap(),
            Command::Serve(Box::default())
        );
        assert_eq!(
            parse_args(&sv(&["serve"])).unwrap(),
            Command::Serve(Box::default())
        );

        let default_opts = ServeOptions::default();
        assert_eq!(default_opts.wal_dir, PathBuf::from("/tmp/zora-v4-wal"));
        assert_eq!(default_opts.wal_flush_secs, 120);
        assert!(!default_opts.read_only);

        let parsed = parse_args(&sv(&[
            "serve",
            "--ubus-sock",
            "/tmp/test.sock",
            "--ubus-object=zora.test",
            "--http-bind",
            "0.0.0.0:9531",
            "--web-dir",
            "/srv/zora",
            "--state-dir",
            "/tmp/state",
            "--tmp-dir=/tmp/run",
            "--wal-dir",
            "/tmp/custom-wal",
            "--wal-flush-secs=0",
            "--token-file",
            "/tmp/tokens.json",
            "--api-config",
            "/tmp/api.json",
            "--no-ebpf",
            "--ebpf-ifaces",
            "br-lan, wg0 , ",
            "--no-ubus",
            "--no-http",
            "--read-only",
        ]))
        .unwrap();

        match parsed {
            Command::Serve(opts) => {
                assert_eq!(opts.ubus_sock, "/tmp/test.sock");
                assert_eq!(opts.ubus_object, "zora.test");
                assert_eq!(opts.http_bind, "0.0.0.0:9531".parse().unwrap());
                assert_eq!(opts.web_dir, Some(PathBuf::from("/srv/zora")));
                assert_eq!(opts.state_dir, PathBuf::from("/tmp/state"));
                assert_eq!(opts.tmp_dir, PathBuf::from("/tmp/run"));
                assert_eq!(opts.wal_dir, PathBuf::from("/tmp/custom-wal"));
                assert_eq!(opts.wal_flush_secs, 0);
                assert_eq!(opts.token_file, PathBuf::from("/tmp/tokens.json"));
                assert_eq!(opts.api_config, PathBuf::from("/tmp/api.json"));
                assert!(opts.no_ebpf);
                assert_eq!(opts.ebpf_ifaces, vec!["br-lan", "wg0"]);
                assert!(opts.no_ubus);
                assert!(opts.no_http);
                assert!(opts.read_only);
            }
            other => panic!("expected Serve, got {other:?}"),
        }

        assert!(parse_args(&sv(&["serve", "--wal-flush-secs", "not-a-num"])).is_err());
        assert!(parse_args(&sv(&["serve", "--read-only=true"])).is_err());
    }

    #[test]
    fn parse_token_version_and_help_commands() {
        assert_eq!(parse_args(&sv(&["--version"])).unwrap(), Command::Version);
        assert_eq!(parse_args(&sv(&["--help"])).unwrap(), Command::Help);

        assert_eq!(
            parse_args(&sv(&[
                "token",
                "create",
                "--name",
                "panel",
                "--scope",
                "admin",
                "--token-file",
                "/tmp/t.json",
            ]))
            .unwrap(),
            Command::Token(TokenCommand::Create {
                name: "panel".to_string(),
                scope: TokenScope::Admin,
                token_file: PathBuf::from("/tmp/t.json"),
                json: false,
            })
        );

        assert_eq!(
            parse_args(&sv(&["token", "list", "--token-file=/tmp/t.json"])).unwrap(),
            Command::Token(TokenCommand::List {
                token_file: PathBuf::from("/tmp/t.json"),
                json: false,
            })
        );

        assert_eq!(
            parse_args(&sv(&["token", "revoke", "tok_1234", "--token-file", "/tmp/t.json"]))
                .unwrap(),
            Command::Token(TokenCommand::Revoke {
                id: "tok_1234".to_string(),
                token_file: PathBuf::from("/tmp/t.json"),
            })
        );

        assert!(parse_args(&sv(&["token", "create"])).is_err());
        assert!(parse_args(&sv(&["token", "revoke"])).is_err());
        assert!(parse_args(&sv(&["--http-bind", "not-an-addr"])).is_err());

        assert_eq!(
            parse_args(&sv(&["realip-patch"])).unwrap(),
            Command::RealipPatch {
                target: PathBuf::from(zora_core::realip::DEFAULT_DISPATCHER_PATH),
            }
        );
        assert_eq!(
            parse_args(&sv(&["realip-patch", "--target", "/tmp/dispatcher.uc"])).unwrap(),
            Command::RealipPatch {
                target: PathBuf::from("/tmp/dispatcher.uc"),
            }
        );
        assert_eq!(
            parse_args(&sv(&["realip-patch", "--target=/tmp/dispatcher.uc"])).unwrap(),
            Command::RealipPatch {
                target: PathBuf::from("/tmp/dispatcher.uc"),
            }
        );
        assert!(parse_args(&sv(&["realip-patch", "--unknown"])).is_err());
    }

    #[test]
    fn token_cli_create_list_revoke_roundtrip() {
        let path = std::env::temp_dir().join(format!(
            "zorad-cli-token-test-{}.json",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);

        run_token_command(TokenCommand::Create {
            name: "wallboard".to_string(),
            scope: TokenScope::Readonly,
            token_file: path.clone(),
            json: false,
        })
        .expect("token create");

        let list = TokenStore::list_tokens_in_file(&path).expect("list tokens");
        assert_eq!(list.len(), 1);
        let id = list[0].id.clone();

        run_token_command(TokenCommand::List {
            token_file: path.clone(),
            json: false,
        })
        .expect("token list");

        run_token_command(TokenCommand::Revoke {
            id: id.clone(),
            token_file: path.clone(),
        })
        .expect("token revoke");

        assert!(run_token_command(TokenCommand::Revoke {
            id,
            token_file: path.clone(),
        })
        .is_err());

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn serve_runtime_caps_worker_threads() {
        let rt = build_serve_runtime().expect("build serve runtime");
        assert_eq!(rt.metrics().num_workers(), TOKIO_WORKER_THREADS);
    }

    #[test]
    fn read_tz_file_trims_and_ignores_blank_or_missing() {
        let base = std::env::temp_dir().join(format!("zorad-tz-test-{}", std::process::id()));
        let valid = base.with_extension("valid");
        let blank = base.with_extension("blank");
        let missing = base.with_extension("missing");

        std::fs::write(&valid, "  CST-8\r\n").expect("write valid tz");
        std::fs::write(&blank, " \n\t\r\n").expect("write blank tz");
        let _ = std::fs::remove_file(&missing);

        assert_eq!(read_tz_file(&valid).as_deref(), Some("CST-8"));
        assert_eq!(read_tz_file(&blank), None);
        assert_eq!(read_tz_file(&missing), None);

        let _ = std::fs::remove_file(&valid);
        let _ = std::fs::remove_file(&blank);
    }

    #[test]
    fn parse_ops_subcommands() {
        let sv = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            parse_args(&sv(&["doctor", "--state-dir", "/tmp/s", "--json"])).unwrap(),
            Command::Doctor {
                state_dir: PathBuf::from("/tmp/s"),
                tmp_dir: PathBuf::from(DEFAULT_TMP_DIR),
                json: true,
            }
        );
        assert_eq!(
            parse_args(&sv(&["backup", "/tmp/out.tar.gz", "--state-dir=/tmp/s"])).unwrap(),
            Command::Backup {
                out: PathBuf::from("/tmp/out.tar.gz"),
                state_dir: PathBuf::from("/tmp/s"),
                tmp_dir: PathBuf::from(DEFAULT_TMP_DIR),
            }
        );
        assert_eq!(
            parse_args(&sv(&["restore", "/tmp/in.tar.gz", "--dry-run"])).unwrap(),
            Command::Restore {
                input: PathBuf::from("/tmp/in.tar.gz"),
                state_dir: PathBuf::from(DEFAULT_STATE_DIR),
                tmp_dir: PathBuf::from(DEFAULT_TMP_DIR),
                dry_run: true,
            }
        );
        assert_eq!(
            parse_args(&sv(&["diag-bundle", "/tmp/diag.tar.gz"])).unwrap(),
            Command::DiagBundle {
                out: PathBuf::from("/tmp/diag.tar.gz"),
                state_dir: PathBuf::from(DEFAULT_STATE_DIR),
                tmp_dir: PathBuf::from(DEFAULT_TMP_DIR),
            }
        );
        assert_eq!(
            parse_args(&sv(&["update", "v4.5.0", "--dry-run"])).unwrap(),
            Command::Update {
                version: "v4.5.0".to_string(),
                state_dir: PathBuf::from(DEFAULT_STATE_DIR),
                tmp_dir: PathBuf::from(DEFAULT_TMP_DIR),
                tarball_url: None,
                sha_url: None,
                dry_run: true,
            }
        );
        assert!(parse_args(&sv(&["backup"])).is_err());
        assert!(parse_args(&sv(&["restore"])).is_err());
        assert!(parse_args(&sv(&["diag-bundle"])).is_err());
        assert!(parse_args(&sv(&["update"])).is_err());
    }
}

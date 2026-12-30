//! Minimal low-privilege L2 reference implementation for the Zora module SDK.
//!
//! It exposes read actions `status` and `probe`, write actions `ping` and `echo`,
//! and returns only synthetic capability information. It intentionally has no
//! access to host proxy secrets, WireGuard keys, or root-only files.

use std::os::unix::net::UnixStream;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use zora_module::broker::{authorize_read, authorize_write};
use zora_module::{
    read_frame_opt, write_frame, ErrorCode, ModuleContext, ModuleError, ModuleKind,
    ModuleManifest, WireRequest, WireResponse, ZoraModule, L2_PROTOCOL_VERSION,
};

pub const MODULE_ID: &str = "zora.example.probe";
pub const MODULE_VERSION: &str = "0.1.0";
pub const MANIFEST_JSON: &str = include_str!("../manifest.json");

pub fn example_manifest() -> ModuleManifest {
    serde_json::from_str(MANIFEST_JSON).expect("bundled example manifest must be valid JSON")
}

#[derive(Debug, Clone)]
pub struct ExampleModule {
    manifest: ModuleManifest,
    started: bool,
    started_at: u64,
    ticks: u64,
    requests: u64,
}

impl Default for ExampleModule {
    fn default() -> Self {
        Self::new()
    }
}

impl ExampleModule {
    pub fn new() -> Self {
        Self {
            manifest: example_manifest(),
            started: false,
            started_at: 0,
            ticks: 0,
            requests: 0,
        }
    }

    pub fn started(&self) -> bool {
        self.started
    }

    pub fn ticks(&self) -> u64 {
        self.ticks
    }

    pub fn requests(&self) -> u64 {
        self.requests
    }
}

impl ZoraModule for ExampleModule {
    fn id(&self) -> &str {
        MODULE_ID
    }

    fn manifest(&self) -> &ModuleManifest {
        &self.manifest
    }

    fn start(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        self.started = true;
        self.started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        Ok(())
    }

    fn tick(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        self.ticks = self.ticks.saturating_add(1);
        Ok(())
    }

    fn read(
        &mut self,
        action: &str,
        params: &Value,
        _ctx: &ModuleContext,
    ) -> Result<Value, ModuleError> {
        self.requests = self.requests.saturating_add(1);
        match action {
            "status" => Ok(json!({
                "id": MODULE_ID,
                "version": MODULE_VERSION,
                "started": self.started,
                "started_at": self.started_at,
                "ticks": self.ticks,
                "requests": self.requests,
                "privileged": false,
            })),
            "probe" => Ok(json!({
                "ok": true,
                "id": MODULE_ID,
                "version": MODULE_VERSION,
                "pid": std::process::id(),
                "echo_params": params,
                "secrets_exposed": false,
                "limits": self.manifest.limits,
            })),
            _ => Err(ModuleError::eacces(format!(
                "unsupported read action '{action}'"
            ))),
        }
    }

    fn write(
        &mut self,
        action: &str,
        params: &Value,
        _ctx: &ModuleContext,
    ) -> Result<Value, ModuleError> {
        self.requests = self.requests.saturating_add(1);
        match action {
            "ping" => Ok(json!({
                "pong": true,
                "params": params,
                "id": MODULE_ID,
            })),
            "echo" => Ok(json!({
                "echo": params,
            })),
            _ => Err(ModuleError::eacces(format!(
                "unsupported write action '{action}'"
            ))),
        }
    }

    fn stop(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        self.started = false;
        Ok(())
    }
}

/// Dispatch one wire request against the example L2 logic, enforcing the same
/// broker ACL as the host (`read` only declared read actions; `write` checks
/// declared write actions).
pub fn handle_request(module: &mut ExampleModule, request: &WireRequest) -> WireResponse {
    let manifest = module.manifest().clone();
    match request {
        WireRequest::Hello { protocol } => {
            if *protocol != L2_PROTOCOL_VERSION {
                return WireResponse::Error {
                    code: ErrorCode::Einval.as_str().to_string(),
                    message: format!(
                        "unsupported protocol version {protocol} (expected {L2_PROTOCOL_VERSION})"
                    ),
                };
            }
            WireResponse::Hello {
                protocol: L2_PROTOCOL_VERSION,
                id: manifest.id,
                version: manifest.version,
                kind: ModuleKind::L2,
                read_actions: manifest.read_actions,
                write_actions: manifest.write_actions,
            }
        }
        WireRequest::Status => WireResponse::Status {
            status: if module.started() { "running" } else { "ready" }.to_string(),
            details: json!({
                "id": MODULE_ID,
                "version": MODULE_VERSION,
                "ticks": module.ticks(),
                "requests": module.requests(),
                "privileged": false,
            }),
        },
        WireRequest::Read { action, params } => {
            if let Err(err) = authorize_read(&manifest, action) {
                return WireResponse::from_error(&err);
            }
            let ctx = ModuleContext::new("/nonexistent-module-data", MODULE_ID);
            match module.read(action, params, &ctx) {
                Ok(data) => WireResponse::Read { data },
                Err(err) => WireResponse::from_error(&err),
            }
        }
        WireRequest::Write { action, params } => {
            if let Err(err) = authorize_write(&manifest, action) {
                return WireResponse::from_error(&err);
            }
            let ctx = ModuleContext::new("/nonexistent-module-data", MODULE_ID);
            match module.write(action, params, &ctx) {
                Ok(data) => WireResponse::Write { data },
                Err(err) => WireResponse::from_error(&err),
            }
        }
        WireRequest::Stop => {
            let ctx = ModuleContext::new("/nonexistent-module-data", MODULE_ID);
            let _ = module.stop(&ctx);
            WireResponse::Stop { ok: true }
        }
    }
}

/// Serve one connected L2 client until `stop` or EOF/disconnect.
pub fn serve_connection(
    mut stream: UnixStream,
    module: &mut ExampleModule,
) -> Result<(), ModuleError> {
    loop {
        let Some(request) = read_frame_opt::<_, WireRequest>(&mut stream)? else {
            // Clean peer EOF/disconnect is a normal end of connection.
            return Ok(());
        };
        let is_stop = matches!(request, WireRequest::Stop);
        let response = handle_request(module, &request);
        write_frame(&mut stream, &response)?;
        if is_stop {
            return Ok(());
        }
    }
}

/// Serve one connected L2 client against shared state; returns `Ok(true)` when
/// `WireRequest::Stop` was handled so the listener can exit cleanly.
pub fn serve_connection_shared(
    mut stream: UnixStream,
    module: &std::sync::Mutex<ExampleModule>,
) -> Result<bool, ModuleError> {
    loop {
        let Some(request) = read_frame_opt::<_, WireRequest>(&mut stream)? else {
            return Ok(false);
        };
        let is_stop = matches!(request, WireRequest::Stop);
        let response = {
            let mut guard = module.lock().unwrap_or_else(|e| e.into_inner());
            handle_request(&mut guard, &request)
        };
        write_frame(&mut stream, &response)?;
        if is_stop {
            return Ok(true);
        }
    }
}

/// Run the example manifest validation check (used by installers as a hello probe).
pub fn hello_probe(package_dir: &std::path::Path) -> Result<ModuleManifest, ModuleError> {
    let manifest_path = package_dir.join("manifest.json");
    let bytes = std::fs::read(&manifest_path)
        .map_err(|e| ModuleError::from_io("read installed manifest", e))?;
    let manifest: ModuleManifest = serde_json::from_slice(&bytes)
        .map_err(|e| ModuleError::einval(format!("invalid installed manifest: {e}")))?;
    manifest.validate()?;
    Ok(manifest)
}


#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    use zora_module::{package_sha256, ModuleManifest};

    fn collect_payload(
        root: &Path,
        dir: &Path,
        out: &mut Vec<(String, Vec<u8>, u32)>,
    ) {
        let mut entries: Vec<_> = fs::read_dir(dir)
            .expect("read example package dir")
            .map(|e| e.expect("read entry"))
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name == "target" || name == ".git" || name == "Cargo.lock" {
                continue;
            }
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).expect("stat entry");
            if meta.file_type().is_symlink() {
                panic!("example package must not contain symlinks: {}", path.display());
            }
            if meta.is_dir() {
                collect_payload(root, &path, out);
            } else if meta.is_file() {
                let rel = path
                    .strip_prefix(root)
                    .expect("relative path")
                    .to_string_lossy()
                    .replace('\\', "/");
                if rel == "manifest.json" {
                    continue;
                }
                out.push((
                    rel,
                    fs::read(&path).expect("read payload file"),
                    meta.permissions().mode() & 0o777,
                ));
            }
        }
    }

    #[test]
    fn manifest_sha256_matches_example_package_payload_digest() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut payload = Vec::new();
        collect_payload(root, root, &mut payload);
        let digest = package_sha256(&payload).expect("payload digest");
        let manifest: ModuleManifest =
            serde_json::from_str(super::MANIFEST_JSON).expect("bundled manifest");
        manifest.validate().expect("bundled manifest valid");
        assert_eq!(
            manifest.sha256, digest,
            "example manifest.json sha256 must match package_sha256 over payload files"
        );
    }
}

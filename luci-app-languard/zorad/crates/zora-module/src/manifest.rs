//! Module manifest schema and strict validation.
//!
//! A manifest is the security contract between `zorad`'s fixed module broker and
//! an L1 (in-process) or L2 (out-of-process UDS) module. Paths are always relative
//! and confined below the module data root; read and write action sets are disjoint.

use std::collections::HashSet;
use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use crate::error::{ErrorCode, ModuleError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModuleKind {
    L1,
    L2,
}

impl ModuleKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::L1 => "l1",
            Self::L2 => "l2",
        }
    }
}

/// Data boundary of a module: `local` reads/acts on this router; `remote` talks
/// across the network (e.g. SSH, HTTP, cloud API) and may be slow or unreachable.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModuleScope {
    #[default]
    Local,
    Remote,
}

impl ModuleScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Remote => "remote",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ModuleLimits {
    pub mem_mb: u64,
    pub rpc_timeout_ms: u64,
    pub job_timeout_ms: u64,
}

impl Default for ModuleLimits {
    fn default() -> Self {
        Self {
            mem_mb: 32,
            rpc_timeout_ms: 2_000,
            job_timeout_ms: 10_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModuleManifest {
    pub id: String,
    pub version: String,
    pub kind: ModuleKind,
    #[serde(default)]
    pub scope: ModuleScope,
    #[serde(default)]
    pub min_zorad_version: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub read_actions: Vec<String>,
    #[serde(default)]
    pub write_actions: Vec<String>,
    #[serde(default)]
    pub allowed_paths: Vec<String>,
    #[serde(default)]
    pub ui_entry: Option<String>,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub signature: Option<String>,
    #[serde(default)]
    pub limits: ModuleLimits,
}

impl ModuleManifest {
    /// Canonical bytes that are signed by an Ed25519 module signature.
    /// All fields except `signature` are included; action lists are sorted so
    /// reordering does not invalidate an otherwise equivalent manifest.
    pub fn signing_bytes(&self) -> Vec<u8> {
        fn push_bytes(out: &mut Vec<u8>, label: &str, value: &[u8]) {
            out.extend_from_slice(label.as_bytes());
            out.push(b'\n');
            out.extend_from_slice(&(value.len() as u64).to_be_bytes());
            out.extend_from_slice(value);
        }
        fn push_list(out: &mut Vec<u8>, label: &str, mut items: Vec<&str>) {
            items.sort_unstable();
            out.extend_from_slice(label.as_bytes());
            out.extend_from_slice(&(items.len() as u64).to_be_bytes());
            for item in items {
                out.extend_from_slice(&(item.len() as u64).to_be_bytes());
                out.extend_from_slice(item.as_bytes());
            }
        }
        let mut out = Vec::new();
        push_bytes(&mut out, "zora-module-v1", b"");
        push_bytes(&mut out, "id", self.id.as_bytes());
        push_bytes(&mut out, "version", self.version.as_bytes());
        push_bytes(&mut out, "kind", self.kind.as_str().as_bytes());
        push_bytes(&mut out, "scope", self.scope.as_str().as_bytes());
        push_bytes(
            &mut out,
            "min_zorad_version",
            self.min_zorad_version.as_deref().unwrap_or("").as_bytes(),
        );
        push_bytes(
            &mut out,
            "display_name",
            self.display_name.as_deref().unwrap_or("").as_bytes(),
        );
        push_bytes(
            &mut out,
            "description",
            self.description.as_deref().unwrap_or("").as_bytes(),
        );
        push_list(
            &mut out,
            "read_actions",
            self.read_actions.iter().map(String::as_str).collect(),
        );
        push_list(
            &mut out,
            "write_actions",
            self.write_actions.iter().map(String::as_str).collect(),
        );
        push_list(
            &mut out,
            "allowed_paths",
            self.allowed_paths.iter().map(String::as_str).collect(),
        );
        push_bytes(
            &mut out,
            "ui_entry",
            self.ui_entry.as_deref().unwrap_or("").as_bytes(),
        );
        push_bytes(
            &mut out,
            "sha256",
            self.sha256.to_ascii_lowercase().as_bytes(),
        );
        push_bytes(
            &mut out,
            "limits",
            format!(
                "{}:{}:{}",
                self.limits.mem_mb,
                self.limits.rpc_timeout_ms,
                self.limits.job_timeout_ms
            )
            .as_bytes(),
        );
        out
    }

    pub fn validate(&self) -> Result<(), ModuleError> {
        validate_manifest(self)
    }
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Safe module ID: lowercase ASCII alphanumerics plus `. _ -`, no `..`,
/// no path separators or whitespace, 1..=64 chars.
pub fn is_valid_module_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 64 || id.contains("..") {
        return false;
    }
    let mut bytes = id.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    if id.ends_with(['.', '-', '_']) {
        return false;
    }
    id.bytes().all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
    })
}

pub fn is_safe_version(version: &str) -> bool {
    if version.is_empty() || version.len() > 64 || version.contains("..") {
        return false;
    }
    let mut bytes = version.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    version
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'+' | b'-'))
}

pub fn is_safe_action(action: &str) -> bool {
    if action.is_empty() || action.len() > 64 || action.contains("..") {
        return false;
    }
    let mut bytes = action.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    action.bytes().all(|b| {
        b.is_ascii_lowercase()
            || b.is_ascii_digit()
            || matches!(b, b'.' | b'_' | b':' | b'-')
    })
}

/// Relative manifest/package path syntax check: no absolute paths, no `..`,
/// no `.` segments, no empty segments, no backslashes, quotes or control bytes.
pub fn is_safe_relative_path(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > 512 {
        return false;
    }
    if raw.contains('\\') || raw.contains("..") {
        return false;
    }
    if raw
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\'' | '\0'))
    {
        return false;
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        return false;
    }
    for segment in raw.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return false;
        }
    }
    path.components().all(|c| matches!(c, Component::Normal(_)))
}

fn is_safe_ui_entry(raw: &str) -> bool {
    if !is_safe_relative_path(raw) {
        return false;
    }
    let lower = raw.to_ascii_lowercase();
    [".html", ".htm", ".js", ".mjs", ".css", ".png", ".jpg", ".jpeg", ".webp"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn validate_action_list<'a>(
    list: &'a [String],
    field: &str,
) -> Result<HashSet<&'a str>, ModuleError> {
    if list.len() > 256 {
        return Err(ModuleError::einval(format!(
            "{field} must contain at most 256 actions"
        )));
    }
    let mut seen = HashSet::with_capacity(list.len());
    for action in list {
        if !is_safe_action(action) {
            return Err(ModuleError::einval(format!(
                "invalid action '{action}' in {field}"
            )));
        }
        if !seen.insert(action.as_str()) {
            return Err(ModuleError::einval(format!(
                "duplicate action '{action}' in {field}"
            )));
        }
    }
    Ok(seen)
}

/// Strict manifest validation. Returns `EINVAL` with a precise reason on failure.
pub fn validate_manifest(manifest: &ModuleManifest) -> Result<(), ModuleError> {
    if !is_valid_module_id(&manifest.id) {
        return Err(ModuleError::new(
            ErrorCode::Einval,
            format!("invalid module id '{}'", manifest.id),
        ));
    }
    if !is_safe_version(&manifest.version) {
        return Err(ModuleError::einval(format!(
            "invalid module version '{}'",
            manifest.version
        )));
    }
    if let Some(min_v) = manifest.min_zorad_version.as_deref() {
        if !is_safe_version(min_v) {
            return Err(ModuleError::einval(format!(
                "invalid min_zorad_version '{min_v}'"
            )));
        }
    }
    if let Some(name) = manifest.display_name.as_deref() {
        if name.trim().is_empty() || name.len() > 80 || name.chars().any(char::is_control) {
            return Err(ModuleError::einval("invalid display_name"));
        }
    }
    if let Some(desc) = manifest.description.as_deref() {
        if desc.len() > 280 || desc.chars().any(char::is_control) {
            return Err(ModuleError::einval("invalid description"));
        }
    }
    let read = validate_action_list(&manifest.read_actions, "read_actions")?;
    let write = validate_action_list(&manifest.write_actions, "write_actions")?;
    for action in &write {
        if read.contains(action) {
            return Err(ModuleError::einval(format!(
                "read_actions and write_actions must be disjoint (overlap: '{action}')"
            )));
        }
    }
    if manifest.allowed_paths.len() > 128 {
        return Err(ModuleError::einval(
            "allowed_paths must contain at most 128 entries",
        ));
    }
    for raw in &manifest.allowed_paths {
        if !is_safe_relative_path(raw) {
            return Err(ModuleError::einval(format!(
                "invalid allowed_path '{raw}' (relative, no traversal)"
            )));
        }
    }
    if let Some(ui) = manifest.ui_entry.as_deref() {
        if !is_safe_ui_entry(ui) {
            return Err(ModuleError::einval(format!(
                "invalid ui_entry '{ui}'"
            )));
        }
    }
    if !is_hex64(&manifest.sha256) {
        return Err(ModuleError::einval(
            "sha256 must be exactly 64 lowercase hexadecimal characters",
        ));
    }
    if let Some(sig) = manifest.signature.as_deref() {
        if sig.is_empty()
            || sig.len() > 512
            || sig.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(ModuleError::einval("invalid module signature format"));
        }
    }
    if manifest.limits.mem_mb == 0 || manifest.limits.mem_mb > 1024 {
        return Err(ModuleError::einval("limits.mem_mb must be 1..=1024"));
    }
    if !(10..=60_000).contains(&manifest.limits.rpc_timeout_ms) {
        return Err(ModuleError::einval(
            "limits.rpc_timeout_ms must be 10..=60000",
        ));
    }
    if !(10..=600_000).contains(&manifest.limits.job_timeout_ms) {
        return Err(ModuleError::einval(
            "limits.job_timeout_ms must be 10..=600000",
        ));
    }
    Ok(())
}

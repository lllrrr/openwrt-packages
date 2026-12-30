//! Signed remote module catalog index (`index.json`) and semver compatibility helpers.
//!
//! `zorad` only fetches catalog indices over HTTPS when an administrator explicitly
//! triggers a refresh. Archives and indices are strictly validated before extraction
//! or installation.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::error::ModuleError;
use crate::manifest::{
    is_safe_version, is_valid_module_id, ModuleKind, ModuleScope,
};
use crate::verifier::{hex_decode, Ed25519Verifier};

pub const CATALOG_SCHEMA_VERSION: u32 = 1;
pub const MAX_CATALOG_BYTES: usize = 1024 * 1024;
pub const MAX_ARCHIVE_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_UNPACKED_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_CATALOG_MODULES: usize = 256;
pub const MAX_MODULE_VERSIONS: usize = 20;
pub const SUPPORTED_ARCHES: [&str; 2] = ["x86_64", "aarch64"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogArchArtifact {
    pub url: String,
    pub archive_sha256: String,
    pub package_sha256: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub signature: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogVersion {
    pub version: String,
    #[serde(default)]
    pub min_zorad_version: Option<String>,
    #[serde(default)]
    pub changelog: Option<String>,
    #[serde(default)]
    pub artifacts: BTreeMap<String, CatalogArchArtifact>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogModule {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub version: String,
    pub kind: ModuleKind,
    #[serde(default)]
    pub scope: ModuleScope,
    #[serde(default)]
    pub min_zorad_version: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default)]
    pub changelog: Option<String>,
    #[serde(default)]
    pub artifacts: BTreeMap<String, CatalogArchArtifact>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<CatalogVersion>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogIndex {
    pub schema_version: u32,
    pub generated_at: u64,
    #[serde(default)]
    pub modules: Vec<CatalogModule>,
    #[serde(default)]
    pub signature: Option<String>,
}

impl CatalogIndex {
    /// Canonical length-prefixed bytes covered by the index Ed25519 signature.
    /// Modules are sorted by ID so serialization order never breaks verification.
    pub fn signing_bytes(&self) -> Vec<u8> {
        fn push_bytes(out: &mut Vec<u8>, label: &str, value: &[u8]) {
            out.extend_from_slice(label.as_bytes());
            out.push(b'\n');
            out.extend_from_slice(&(value.len() as u64).to_be_bytes());
            out.extend_from_slice(value);
        }
        let mut out = Vec::new();
        push_bytes(&mut out, "zora-catalog-v1", b"");
        push_bytes(
            &mut out,
            "schema_version",
            self.schema_version.to_string().as_bytes(),
        );
        push_bytes(
            &mut out,
            "generated_at",
            self.generated_at.to_string().as_bytes(),
        );
        let mut mods: Vec<&CatalogModule> = self.modules.iter().collect();
        mods.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        push_bytes(&mut out, "module_count", mods.len().to_string().as_bytes());
        for m in mods {
            push_bytes(&mut out, "id", m.id.as_bytes());
            push_bytes(&mut out, "name", m.name.as_bytes());
            push_bytes(&mut out, "description", m.description.as_bytes());
            push_bytes(&mut out, "version", m.version.as_bytes());
            push_bytes(&mut out, "kind", m.kind.as_str().as_bytes());
            push_bytes(&mut out, "scope", m.scope.as_str().as_bytes());
            push_bytes(
                &mut out,
                "min_zorad_version",
                m.min_zorad_version.as_deref().unwrap_or("").as_bytes(),
            );
            push_bytes(
                &mut out,
                "homepage",
                m.homepage.as_deref().unwrap_or("").as_bytes(),
            );
            push_bytes(
                &mut out,
                "changelog",
                m.changelog.as_deref().unwrap_or("").as_bytes(),
            );
            push_bytes(
                &mut out,
                "artifact_count",
                m.artifacts.len().to_string().as_bytes(),
            );
            for (arch, art) in &m.artifacts {
                push_bytes(&mut out, "arch", arch.as_bytes());
                push_bytes(&mut out, "url", art.url.as_bytes());
                push_bytes(
                    &mut out,
                    "archive_sha256",
                    art.archive_sha256.to_ascii_lowercase().as_bytes(),
                );
                push_bytes(
                    &mut out,
                    "package_sha256",
                    art.package_sha256.to_ascii_lowercase().as_bytes(),
                );
                push_bytes(
                    &mut out,
                    "size_bytes",
                    art.size_bytes.to_string().as_bytes(),
                );
                push_bytes(
                    &mut out,
                    "artifact_sig",
                    art.signature.as_deref().unwrap_or("").as_bytes(),
                );
            }
            // Only extend signing bytes when `versions` is non-empty so signed v1
            // catalogs without `versions` remain 100% byte-identical.
            if !m.versions.is_empty() {
                push_bytes(
                    &mut out,
                    "version_count",
                    m.versions.len().to_string().as_bytes(),
                );
                for v in &m.versions {
                    push_bytes(&mut out, "hist_version", v.version.as_bytes());
                    push_bytes(
                        &mut out,
                        "hist_min_zorad_version",
                        v.min_zorad_version.as_deref().unwrap_or("").as_bytes(),
                    );
                    push_bytes(
                        &mut out,
                        "hist_changelog",
                        v.changelog.as_deref().unwrap_or("").as_bytes(),
                    );
                    push_bytes(
                        &mut out,
                        "hist_artifact_count",
                        v.artifacts.len().to_string().as_bytes(),
                    );
                    for (arch, art) in &v.artifacts {
                        push_bytes(&mut out, "hist_arch", arch.as_bytes());
                        push_bytes(&mut out, "hist_url", art.url.as_bytes());
                        push_bytes(
                            &mut out,
                            "hist_archive_sha256",
                            art.archive_sha256.to_ascii_lowercase().as_bytes(),
                        );
                        push_bytes(
                            &mut out,
                            "hist_package_sha256",
                            art.package_sha256.to_ascii_lowercase().as_bytes(),
                        );
                        push_bytes(
                            &mut out,
                            "hist_size_bytes",
                            art.size_bytes.to_string().as_bytes(),
                        );
                        push_bytes(
                            &mut out,
                            "hist_artifact_sig",
                            art.signature.as_deref().unwrap_or("").as_bytes(),
                        );
                    }
                }
            }
        }
        out
    }

    pub fn validate(&self) -> Result<(), ModuleError> {
        validate_catalog(self)
    }

    pub fn verify_signature(&self, verifier: &Ed25519Verifier) -> Result<(), ModuleError> {
        let sig_hex = self
            .signature
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ModuleError::esignature("catalog index is unsigned"))?;
        let sig = hex_decode(sig_hex)?;
        verifier.verify_raw(&self.signing_bytes(), &sig)
    }
}

fn is_hex64_lower(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn is_safe_https_url(raw: &str) -> bool {
    let s = raw.trim();
    if !s.starts_with("https://") || s.len() > 1024 {
        return false;
    }
    if s.chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '\'' | '\\'))
    {
        return false;
    }
    let rest = &s["https://".len()..];
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    !host.is_empty() && !host.contains('@')
}

fn is_clean_text(s: &str, max_len: usize) -> bool {
    s.len() <= max_len && !s.chars().any(|c| c.is_control())
}

fn validate_artifacts(
    label: &str,
    artifacts: &BTreeMap<String, CatalogArchArtifact>,
) -> Result<(), ModuleError> {
    if artifacts.is_empty() {
        return Err(ModuleError::einval(format!(
            "catalog module '{label}' has no artifacts"
        )));
    }
    for (arch, art) in artifacts {
        if !SUPPORTED_ARCHES.contains(&arch.as_str()) {
            return Err(ModuleError::einval(format!(
                "unsupported arch '{arch}' for '{label}'"
            )));
        }
        if !is_safe_https_url(&art.url) {
            return Err(ModuleError::einval(format!(
                "artifact URL for '{label}/{arch}' must be valid https://"
            )));
        }
        if !is_hex64_lower(&art.archive_sha256) {
            return Err(ModuleError::einval(format!(
                "archive_sha256 for '{label}/{arch}' must be 64 lowercase hex chars"
            )));
        }
        if !is_hex64_lower(&art.package_sha256) {
            return Err(ModuleError::einval(format!(
                "package_sha256 for '{label}/{arch}' must be 64 lowercase hex chars"
            )));
        }
        if art.size_bytes == 0 || art.size_bytes > MAX_ARCHIVE_BYTES {
            return Err(ModuleError::einval(format!(
                "size_bytes for '{label}/{arch}' must be 1..={MAX_ARCHIVE_BYTES}"
            )));
        }
        if let Some(sig) = art.signature.as_deref() {
            if sig.is_empty()
                || sig.len() > 256
                || sig.chars().any(|c| c.is_control() || c.is_whitespace())
            {
                return Err(ModuleError::einval(format!(
                    "invalid artifact signature format for '{label}/{arch}'"
                )));
            }
        }
    }
    Ok(())
}

pub fn validate_catalog(index: &CatalogIndex) -> Result<(), ModuleError> {
    if index.schema_version != CATALOG_SCHEMA_VERSION {
        return Err(ModuleError::einval(format!(
            "unsupported catalog schema_version {} (expected {CATALOG_SCHEMA_VERSION})",
            index.schema_version
        )));
    }
    if index.generated_at == 0 {
        return Err(ModuleError::einval("catalog generated_at must be non-zero"));
    }
    if index.modules.len() > MAX_CATALOG_MODULES {
        return Err(ModuleError::einval(format!(
            "catalog exceeds {MAX_CATALOG_MODULES} modules"
        )));
    }
    if let Some(sig) = index.signature.as_deref() {
        if sig.is_empty() || sig.len() > 256 || sig.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(ModuleError::einval("invalid catalog signature format"));
        }
    }
    let mut seen_ids = HashSet::with_capacity(index.modules.len());
    for m in &index.modules {
        if !is_valid_module_id(&m.id) {
            return Err(ModuleError::einval(format!(
                "invalid catalog module id '{}'",
                m.id
            )));
        }
        if !seen_ids.insert(m.id.as_str()) {
            return Err(ModuleError::einval(format!(
                "duplicate catalog module id '{}'",
                m.id
            )));
        }
        if m.name.trim().is_empty() || !is_clean_text(&m.name, 80) {
            return Err(ModuleError::einval(format!(
                "invalid catalog module name for '{}'",
                m.id
            )));
        }
        if !is_clean_text(&m.description, 280) {
            return Err(ModuleError::einval(format!(
                "invalid catalog description for '{}'",
                m.id
            )));
        }
        if m.kind != ModuleKind::L2 {
            return Err(ModuleError::einval(format!(
                "catalog module '{}' must be kind 'l2'",
                m.id
            )));
        }
        if !is_safe_version(&m.version) {
            return Err(ModuleError::einval(format!(
                "invalid catalog version '{}' for '{}'",
                m.version, m.id
            )));
        }
        if let Some(min_v) = m.min_zorad_version.as_deref() {
            if !is_safe_version(min_v) {
                return Err(ModuleError::einval(format!(
                    "invalid min_zorad_version '{min_v}' for '{}'",
                    m.id
                )));
            }
        }
        if let Some(hp) = m.homepage.as_deref() {
            if !hp.is_empty() && !is_safe_https_url(hp) {
                return Err(ModuleError::einval(format!(
                    "invalid homepage URL for '{}'",
                    m.id
                )));
            }
        }
        if let Some(cl) = m.changelog.as_deref() {
            if cl.len() > 2048 || cl.chars().any(|c| c.is_control() && c != '\n') {
                return Err(ModuleError::einval(format!(
                    "invalid changelog for '{}'",
                    m.id
                )));
            }
        }
        validate_artifacts(&m.id, &m.artifacts)?;
        if m.versions.len() > MAX_MODULE_VERSIONS {
            return Err(ModuleError::einval(format!(
                "catalog module '{}' exceeds {MAX_MODULE_VERSIONS} versions",
                m.id
            )));
        }
        let mut seen_versions = HashSet::with_capacity(m.versions.len());
        for v in &m.versions {
            if !is_safe_version(&v.version) {
                return Err(ModuleError::einval(format!(
                    "invalid catalog version '{}' in versions[] for '{}'",
                    v.version, m.id
                )));
            }
            if !seen_versions.insert(v.version.as_str()) {
                return Err(ModuleError::einval(format!(
                    "duplicate catalog version '{}' for '{}'",
                    v.version, m.id
                )));
            }
            if let Some(min_v) = v.min_zorad_version.as_deref() {
                if !min_v.is_empty() && !is_safe_version(min_v) {
                    return Err(ModuleError::einval(format!(
                        "invalid min_zorad_version '{min_v}' for '{}@{}'",
                        m.id, v.version
                    )));
                }
            }
            if let Some(cl) = v.changelog.as_deref() {
                if cl.len() > 2048 || cl.chars().any(|c| c.is_control() && c != '\n') {
                    return Err(ModuleError::einval(format!(
                        "invalid changelog for '{}@{}'",
                        m.id, v.version
                    )));
                }
            }
            validate_artifacts(&format!("{}@{}", m.id, v.version), &v.artifacts)?;
        }
    }
    Ok(())
}

/// Parse a semver core triple `(major, minor, patch)` plus optional pre-release tag.
fn parse_semver(raw: &str) -> Option<(u64, u64, u64, Option<&str>)> {
    let s = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let no_build = s.split('+').next()?;
    let (core, pre) = match no_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (no_build, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

/// Compare two semver strings; pre-release versions rank below their release.
pub fn compare_semver(a: &str, b: &str) -> Option<Ordering> {
    let (amaj, amin, apat, apre) = parse_semver(a)?;
    let (bmaj, bmin, bpat, bpre) = parse_semver(b)?;
    let ord = (amaj, amin, apat).cmp(&(bmaj, bmin, bpat));
    if ord != Ordering::Equal {
        return Some(ord);
    }
    match (apre, bpre) {
        (None, None) => Some(Ordering::Equal),
        (None, Some(_)) => Some(Ordering::Greater),
        (Some(_), None) => Some(Ordering::Less),
        (Some(ap), Some(bp)) => Some(ap.cmp(bp)),
    }
}

/// Check whether `current_zorad_version` satisfies `min_zorad_version`.
pub fn is_zorad_compatible(current_zorad_version: &str, min_zorad_version: Option<&str>) -> bool {
    let Some(min_v) = min_zorad_version.filter(|s| !s.trim().is_empty()) else {
        return true;
    };
    match compare_semver(current_zorad_version, min_v) {
        Some(Ordering::Greater | Ordering::Equal) => true,
        Some(Ordering::Less) => false,
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;
    use crate::verifier::hex_encode;
    use ed25519_dalek::{Signer, SigningKey};

    fn sample_artifact(ver: &str) -> BTreeMap<String, CatalogArchArtifact> {
        let mut map = BTreeMap::new();
        map.insert(
            "x86_64".to_string(),
            CatalogArchArtifact {
                url: format!(
                    "https://github.com/rheatin/zora-modules/releases/download/v{ver}/zora-mod-ap-ssh-{ver}-x86_64-musl.tar.gz"
                ),
                archive_sha256: "a".repeat(64),
                package_sha256: "b".repeat(64),
                size_bytes: 512_000,
                signature: None,
            },
        );
        map
    }

    #[test]
    fn test_v1_catalog_without_versions_byte_identical_signing_bytes_and_verifies() {
        let v1_json = format!(
            r#"{{
              "schema_version": 1,
              "generated_at": 1798625000,
              "modules": [{{
                "id": "zora.ap.ssh",
                "name": "AP SSH",
                "description": "Read-only AP telemetry over SSH",
                "version": "0.1.1",
                "kind": "l2",
                "scope": "remote",
                "min_zorad_version": "4.4.0",
                "homepage": "https://github.com/rheatin/zora-modules",
                "changelog": "Initial release",
                "artifacts": {{
                  "x86_64": {{
                    "url": "https://github.com/rheatin/zora-modules/releases/download/v0.1.1/zora-mod-ap-ssh-0.1.1-x86_64-musl.tar.gz",
                    "archive_sha256": "{a}",
                    "package_sha256": "{b}",
                    "size_bytes": 512000
                  }}
                }}
              }}]
            }}"#,
            a = "a".repeat(64),
            b = "b".repeat(64),
        );

        let mut index: CatalogIndex = serde_json::from_str(&v1_json).unwrap();
        assert!(index.modules[0].versions.is_empty());
        validate_catalog(&index).unwrap();

        // Manually construct exact legacy v1 signing_bytes layout (no version_count bytes).
        fn push_v1(out: &mut Vec<u8>, label: &str, value: &[u8]) {
            out.extend_from_slice(label.as_bytes());
            out.push(b'\n');
            out.extend_from_slice(&(value.len() as u64).to_be_bytes());
            out.extend_from_slice(value);
        }
        let mut expected_v1 = Vec::new();
        push_v1(&mut expected_v1, "zora-catalog-v1", b"");
        push_v1(&mut expected_v1, "schema_version", b"1");
        push_v1(&mut expected_v1, "generated_at", b"1798625000");
        push_v1(&mut expected_v1, "module_count", b"1");
        push_v1(&mut expected_v1, "id", b"zora.ap.ssh");
        push_v1(&mut expected_v1, "name", b"AP SSH");
        push_v1(&mut expected_v1, "description", b"Read-only AP telemetry over SSH");
        push_v1(&mut expected_v1, "version", b"0.1.1");
        push_v1(&mut expected_v1, "kind", b"l2");
        push_v1(&mut expected_v1, "scope", b"remote");
        push_v1(&mut expected_v1, "min_zorad_version", b"4.4.0");
        push_v1(&mut expected_v1, "homepage", b"https://github.com/rheatin/zora-modules");
        push_v1(&mut expected_v1, "changelog", b"Initial release");
        push_v1(&mut expected_v1, "artifact_count", b"1");
        push_v1(&mut expected_v1, "arch", b"x86_64");
        push_v1(
            &mut expected_v1,
            "url",
            b"https://github.com/rheatin/zora-modules/releases/download/v0.1.1/zora-mod-ap-ssh-0.1.1-x86_64-musl.tar.gz",
        );
        push_v1(&mut expected_v1, "archive_sha256", "a".repeat(64).as_bytes());
        push_v1(&mut expected_v1, "package_sha256", "b".repeat(64).as_bytes());
        push_v1(&mut expected_v1, "size_bytes", b"512000");
        push_v1(&mut expected_v1, "artifact_sig", b"");

        assert_eq!(
            index.signing_bytes(),
            expected_v1,
            "v1 catalog without versions must produce byte-identical signing_bytes"
        );

        let signing_key = SigningKey::from_bytes(&[11u8; 32]);
        let verifier = Ed25519Verifier::new(signing_key.verifying_key().to_bytes()).unwrap();
        let sig = signing_key.sign(&expected_v1);
        index.signature = Some(hex_encode(&sig.to_bytes()));
        assert!(index.verify_signature(&verifier).is_ok());

        // Serializing skips empty `versions`.
        let reserialized = serde_json::to_string(&index).unwrap();
        assert!(!reserialized.contains("\"versions\""));
    }

    #[test]
    fn test_catalog_with_versions_validates_signs_verifies_and_rejects_invalid() {
        let mut index = CatalogIndex {
            schema_version: CATALOG_SCHEMA_VERSION,
            generated_at: 1_798_625_000,
            modules: vec![CatalogModule {
                id: "zora.ap.ssh".to_string(),
                name: "AP SSH".to_string(),
                description: "Read-only AP telemetry over SSH".to_string(),
                version: "0.1.2".to_string(),
                kind: ModuleKind::L2,
                scope: ModuleScope::Remote,
                min_zorad_version: Some("4.4.0".to_string()),
                homepage: Some("https://github.com/rheatin/zora-modules".to_string()),
                changelog: Some("Add multi-version support".to_string()),
                artifacts: sample_artifact("0.1.2"),
                versions: vec![
                    CatalogVersion {
                        version: "0.1.2".to_string(),
                        min_zorad_version: Some("4.4.0".to_string()),
                        changelog: Some("Add multi-version support".to_string()),
                        artifacts: sample_artifact("0.1.2"),
                    },
                    CatalogVersion {
                        version: "0.1.1".to_string(),
                        min_zorad_version: Some("4.4.0".to_string()),
                        changelog: Some("Fix KB memory".to_string()),
                        artifacts: sample_artifact("0.1.1"),
                    },
                ],
            }],
            signature: None,
        };
        validate_catalog(&index).unwrap();

        let signing_key = SigningKey::from_bytes(&[19u8; 32]);
        let verifier = Ed25519Verifier::new(signing_key.verifying_key().to_bytes()).unwrap();
        let sig = signing_key.sign(&index.signing_bytes());
        index.signature = Some(hex_encode(&sig.to_bytes()));
        assert!(index.verify_signature(&verifier).is_ok());

        // Tampering with a historical version entry invalidates signature.
        let mut tampered = index.clone();
        tampered.modules[0].versions[1].changelog = Some("Tampered".to_string());
        assert_eq!(
            tampered.verify_signature(&verifier).unwrap_err().code,
            ErrorCode::Esignature
        );

        // Empty version rejected.
        let mut empty_ver = index.clone();
        empty_ver.modules[0].versions[1].version = String::new();
        assert!(validate_catalog(&empty_ver).is_err());

        // Duplicate version rejected.
        let mut dup_ver = index.clone();
        dup_ver.modules[0].versions[1].version = "0.1.2".to_string();
        assert!(validate_catalog(&dup_ver).is_err());

        // Non-HTTPS artifact URL in versions[] rejected.
        let mut bad_url = index.clone();
        bad_url.modules[0].versions[1]
            .artifacts
            .get_mut("x86_64")
            .unwrap()
            .url = "http://insecure.example/mod.tar.gz".to_string();
        assert!(validate_catalog(&bad_url).is_err());

        // Bad sha256 in versions[] rejected.
        let mut bad_sha = index.clone();
        bad_sha.modules[0].versions[1]
            .artifacts
            .get_mut("x86_64")
            .unwrap()
            .archive_sha256 = "not-hex".to_string();
        assert!(validate_catalog(&bad_sha).is_err());

        // Exceeding MAX_MODULE_VERSIONS (20) rejected.
        let mut too_many = index.clone();
        too_many.modules[0].versions = (0..=MAX_MODULE_VERSIONS)
            .map(|i| CatalogVersion {
                version: format!("0.1.{i}"),
                min_zorad_version: None,
                changelog: None,
                artifacts: sample_artifact(&format!("0.1.{i}")),
            })
            .collect();
        assert!(validate_catalog(&too_many).is_err());
    }
}

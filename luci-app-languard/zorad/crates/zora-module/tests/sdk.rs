use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs;
use std::os::unix::ffi::OsStringExt;
use std::os::unix::fs::symlink;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};
use zora_module::broker::{
    authorize, authorize_admin, authorize_read, authorize_write, http_module_action_path,
    BrokerAccess, BROKER_UBUS_METHODS,
};
use zora_module::path_confinement::{ensure_confined_dir, ConfinedDir};
use zora_module::supervisor::{Supervisor, SupervisorDecision, SupervisorPolicy};
use zora_module::uds::{
    decode_frame, encode_frame, exchange, exchange_with_timeout, peer_credentials,
    peer_credentials_supported, read_frame, read_frame_opt, set_socket_timeouts,
    verify_peer_credentials, write_frame, WireRequest, WireResponse, L2_PROTOCOL_VERSION,
    MAX_FRAME_BYTES,
};
use zora_module::{
    compare_semver, hex_encode, is_safe_relative_path, is_valid_module_id, is_zorad_compatible,
    package_sha256, sha256_hex, validate_catalog, validate_manifest, CatalogArchArtifact,
    CatalogIndex, CatalogModule, Ed25519Verifier, ErrorCode, ModuleError, ModuleKind,
    ModuleLimits, ModuleManifest, ModuleScope, MonotonicClock, PackageInstaller, Verifier,
    CATALOG_SCHEMA_VERSION, PACKAGE_MAX_FILE_BYTES,
};

static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "zora-module-test-{tag}-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn valid_manifest(id: &str) -> ModuleManifest {
    ModuleManifest {
        id: id.to_string(),
        version: "1.0.0".to_string(),
        kind: ModuleKind::L2,
        scope: ModuleScope::Local,
        min_zorad_version: None,
        display_name: None,
        description: None,
        read_actions: vec!["status".to_string(), "probe".to_string()],
        write_actions: vec!["ping".to_string(), "echo".to_string()],
        allowed_paths: vec!["data".to_string()],
        ui_entry: Some("ui/index.html".to_string()),
        sha256: "a".repeat(64),
        signature: None,
        limits: ModuleLimits::default(),
    }
}

#[test]
fn manifest_validation_rejects_bad_ids_paths_and_overlaps() {
    let good = valid_manifest("zora.example.probe");
    assert!(validate_manifest(&good).is_ok());
    assert!(is_valid_module_id("zora.example.probe"));
    assert!(is_safe_relative_path("data/state.json"));

    for bad_id in [
        "",
        "../escape",
        "bad/id",
        "Upper",
        "has space",
        "trailing-",
        "a..b",
        &"a".repeat(65),
    ] {
        let mut m = good.clone();
        m.id = bad_id.to_string();
        assert!(validate_manifest(&m).is_err(), "id should be rejected: {bad_id:?}");
    }

    for bad_path in ["../etc", "/etc/passwd", "data/../../x", "a//b", "./data", "a\\b"] {
        let mut m = good.clone();
        m.allowed_paths = vec![bad_path.to_string()];
        assert!(
            validate_manifest(&m).is_err(),
            "path should be rejected: {bad_path:?}"
        );
    }

    let mut overlap = good.clone();
    overlap.read_actions = vec!["ping".to_string()];
    overlap.write_actions = vec!["ping".to_string()];
    let err = validate_manifest(&overlap).unwrap_err();
    assert_eq!(err.code, ErrorCode::Einval);
    assert!(err.message.contains("disjoint"));

    let mut bad_ui = good.clone();
    bad_ui.ui_entry = Some("../evil.html".to_string());
    assert!(validate_manifest(&bad_ui).is_err());

    let mut bad_sha = good.clone();
    bad_sha.sha256 = "xyz".to_string();
    assert!(validate_manifest(&bad_sha).is_err());

    let mut bad_limits = good.clone();
    bad_limits.limits.mem_mb = 0;
    assert!(validate_manifest(&bad_limits).is_err());
    bad_limits.limits.mem_mb = 1025;
    assert!(validate_manifest(&bad_limits).is_err());

    let mut upper_sha = good.clone();
    upper_sha.sha256 = "A".repeat(64);
    assert!(validate_manifest(&upper_sha).is_err());

    let mut svg_ui = good.clone();
    svg_ui.ui_entry = Some("ui/icon.svg".to_string());
    assert!(validate_manifest(&svg_ui).is_err());

    // Unknown manifest and limits fields are rejected (deny_unknown_fields).
    let mut val = serde_json::to_value(&good).unwrap();
    val["unexpected_field"] = json!(true);
    assert!(serde_json::from_value::<ModuleManifest>(val).is_err());
    let mut lim = serde_json::to_value(ModuleLimits::default()).unwrap();
    lim["extra_limit"] = json!(1);
    assert!(serde_json::from_value::<ModuleLimits>(lim).is_err());
}

#[test]
fn signing_bytes_length_prefix_prevents_allowed_paths_comma_collision() {
    let mut one = valid_manifest("zora.example.collision");
    one.allowed_paths = vec!["a,b".to_string()];
    let mut two = valid_manifest("zora.example.collision");
    two.allowed_paths = vec!["a".to_string(), "b".to_string()];
    assert!(validate_manifest(&one).is_ok());
    assert!(validate_manifest(&two).is_ok());
    assert_ne!(
        one.signing_bytes(),
        two.signing_bytes(),
        "length-prefixed path lists must not collide on commas"
    );
}

#[test]
fn broker_acl_denies_module_read_write_actions_with_eacces() {
    let manifest = valid_manifest("zora.example.probe");
    assert!(authorize_read(&manifest, "status").is_ok());
    let err = authorize_read(&manifest, "ping").unwrap_err();
    assert_eq!(err.code, ErrorCode::Eacces);
    assert!(err.message.contains("write action"));

    assert!(authorize_write(&manifest, "ping").is_ok());
    // Strict write channel rejects declared read actions; admin module_write allows both.
    assert_eq!(
        authorize_write(&manifest, "status").unwrap_err().code,
        ErrorCode::Eacces
    );
    assert!(authorize_admin(&manifest, "status").is_ok());
    assert!(authorize_admin(&manifest, "ping").is_ok());
    let unknown = authorize(&manifest, BrokerAccess::ModuleWrite, "delete").unwrap_err();
    assert_eq!(unknown.code, ErrorCode::Eacces);
    let unknown_read = authorize(&manifest, BrokerAccess::ModuleRead, "delete").unwrap_err();
    assert_eq!(unknown_read.code, ErrorCode::Eacces);
    let invalid = authorize(&manifest, BrokerAccess::ModuleRead, "../bad").unwrap_err();
    assert_eq!(invalid.code, ErrorCode::Einval);

    assert_eq!(
        BROKER_UBUS_METHODS,
        ["module_list", "module_status", "module_read", "module_write", "module_manage"]
    );
    assert_eq!(
        http_module_action_path("zora.example.probe", "probe").unwrap(),
        "/api/v1/modules/zora.example.probe/probe"
    );
    assert!(http_module_action_path("../bad", "probe").is_err());
}

#[test]
fn path_confinement_rejects_symlink_and_traversal_escapes() {
    let td = TempDir::new("confinement");
    let base = td.path().join("module-root");
    let outside = td.path().join("outside");
    fs::create_dir_all(&base).unwrap();
    fs::create_dir_all(&outside).unwrap();
    fs::write(base.join("safe.txt"), b"safe").unwrap();
    fs::write(outside.join("secret.txt"), b"top-secret").unwrap();
    fs::create_dir_all(base.join("sub")).unwrap();
    fs::write(base.join("sub/inner.txt"), b"inner").unwrap();
    symlink(&outside, base.join("link-dir")).unwrap();
    symlink(outside.join("secret.txt"), base.join("link-file")).unwrap();

    let dir = ConfinedDir::open(&base).unwrap();
    assert_eq!(dir.read("safe.txt").unwrap(), b"safe");
    assert_eq!(dir.read("sub/inner.txt").unwrap(), b"inner");
    dir.write("new.txt", b"written").unwrap();
    assert_eq!(dir.read("new.txt").unwrap(), b"written");
    ensure_confined_dir(&dir, Path::new("nested/deep")).unwrap();
    dir.write("nested/deep/file.bin", b"ok").unwrap();
    assert_eq!(dir.read("nested/deep/file.bin").unwrap(), b"ok");

    for bad in [
        "../outside/secret.txt",
        "/etc/passwd",
        "link-dir/secret.txt",
        "link-file",
        "./safe.txt",
    ] {
        let err = dir.read(bad).unwrap_err();
        assert_eq!(
            err.kind(),
            std::io::ErrorKind::PermissionDenied,
            "escape must be denied: {bad}"
        );
    }
    assert!(dir.write("link-dir/evil.txt", b"x").is_err());
    assert!(dir.read("sub/link-dir/../inner.txt").is_err());
    assert_eq!(
        dir.read("sub").unwrap_err().kind(),
        std::io::ErrorKind::PermissionDenied,
        "directories must be rejected by open_read"
    );

    // Symlinked root itself is rejected by O_NOFOLLOW.
    let root_link = td.path().join("root-link");
    symlink(&base, &root_link).unwrap();
    assert!(ConfinedDir::open(&root_link).is_err());
}

fn write_package(
    source: &Path,
    mut manifest: ModuleManifest,
    files: &[(&str, &[u8])],
) -> ModuleManifest {
    let _ = fs::remove_dir_all(source);
    fs::create_dir_all(source).unwrap();
    let mut payload = Vec::new();
    for (rel, bytes) in files {
        let path = source.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&path, bytes).unwrap();
        payload.push(((*rel).to_string(), bytes.to_vec(), 0o644u32));
    }
    manifest.sha256 = package_sha256(&payload).unwrap();
    let manifest_json = serde_json::to_vec_pretty(&manifest).unwrap();
    fs::write(source.join("manifest.json"), manifest_json).unwrap();
    manifest
}

#[test]
fn installer_is_atomic_and_rolls_back_on_healthcheck_failure() {
    let td = TempDir::new("installer");
    let root = td.path().join("modules");
    let installer = PackageInstaller::new(&root).allow_unsigned(true);
    let id = "zora.example.pkg";

    let src_v1 = td.path().join("pkg-v1");
    let manifest_v1 = write_package(&src_v1, valid_manifest(id), &[("version.txt", b"v1")]);
    let report = installer
        .install_from_dir(&src_v1, |dir| {
            assert_eq!(fs::read(dir.join("version.txt")).unwrap(), b"v1");
            Ok(())
        })
        .unwrap();
    assert_eq!(report.version, "1.0.0");
    assert!(!root.join(".staging").join(id).exists());
    assert_eq!(fs::read(root.join(id).join("version.txt")).unwrap(), b"v1");
    assert!(!root.join(".prev").join(id).exists());
    assert_eq!(manifest_v1.sha256.len(), 64);

    let src_bad = td.path().join("pkg-bad");
    let mut bad_manifest = valid_manifest(id);
    bad_manifest.version = "2.0.0".to_string();
    write_package(&src_bad, bad_manifest, &[("version.txt", b"v2-bad")]);
    let err = installer
        .install_from_dir(&src_bad, |_| Err(ModuleError::einval("hello probe failed")))
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::Einval);
    assert!(err.message.contains("rolled back"));
    assert_eq!(
        fs::read(root.join(id).join("version.txt")).unwrap(),
        b"v1",
        "previous active package must be restored automatically"
    );
    assert!(!root.join(".prev").join(id).exists());
    assert!(!root.join(".staging").join(id).exists());

    let src_v3 = td.path().join("pkg-v3");
    let mut manifest_v3 = valid_manifest(id);
    manifest_v3.version = "3.0.0".to_string();
    write_package(&src_v3, manifest_v3, &[("version.txt", b"v3")]);
    let report = installer
        .install_from_dir(&src_v3, |dir| {
            assert_eq!(fs::read(dir.join("version.txt")).unwrap(), b"v3");
            Ok(())
        })
        .unwrap();
    assert_eq!(report.version, "3.0.0");
    assert_eq!(fs::read(root.join(id).join("version.txt")).unwrap(), b"v3");
    assert_eq!(
        fs::read(root.join(".prev").join(id).join("version.txt")).unwrap(),
        b"v1"
    );

    installer.rollback(id).unwrap();
    assert_eq!(fs::read(root.join(id).join("version.txt")).unwrap(), b"v1");
    assert!(root.join(".staging").join(format!("{id}.failed")).exists());
}

#[test]
fn installer_verifies_real_ed25519_signature_and_digest() {
    let td = TempDir::new("installer-sig");
    let root = td.path().join("modules");
    let src = td.path().join("pkg");
    let signing_key = SigningKey::from_bytes(&[7u8; 32]);
    let public_key = signing_key.verifying_key().to_bytes();
    let id = "zora.example.signed";

    let mut manifest = valid_manifest(id);
    manifest.version = "1.0.0".to_string();
    manifest.sha256 =
        package_sha256(&[("payload.txt".into(), b"signed".to_vec(), 0o644)]).unwrap();
    let sig = signing_key.sign(&manifest.signing_bytes());
    manifest.signature = Some(zora_module::hex_encode(&sig.to_bytes()));
    let _ = fs::remove_dir_all(&src);
    fs::create_dir_all(&src).unwrap();
    fs::write(src.join("payload.txt"), b"signed").unwrap();
    fs::write(src.join("manifest.json"), serde_json::to_vec(&manifest).unwrap()).unwrap();
    assert_eq!(
        manifest.sha256,
        package_sha256(&[("payload.txt".into(), b"signed".to_vec(), 0o644)]).unwrap()
    );
    assert_eq!(manifest.sha256.len(), 64);
    assert_eq!(
        manifest.sha256,
        sha256_hex(&{
            let mut h = Vec::new();
            h.extend_from_slice(&11u64.to_be_bytes());
            h.extend_from_slice(b"payload.txt");
            h.push(0);
            h.extend_from_slice(&6u64.to_be_bytes());
            h.extend_from_slice(b"signed");
            h
        })
    );

    let verifier = Arc::new(Ed25519Verifier::new(public_key).unwrap());
    assert!(verifier.verify(&manifest).is_ok());
    let installer = PackageInstaller::new(&root).with_verifier(verifier);
    installer
        .install_from_dir(&src, |dir| {
            assert_eq!(fs::read(dir.join("payload.txt")).unwrap(), b"signed");
            Ok(())
        })
        .unwrap();
    assert!(root.join(id).join("manifest.json").exists());

    // Signed package without a configured verifier must not silently pass.
    let no_verifier = PackageInstaller::new(td.path().join("modules2"));
    let err = no_verifier.install_from_dir(&src, |_| Ok(())).unwrap_err();
    assert_eq!(err.code, ErrorCode::Esignature);

    // Tampered signature fails Ed25519 verification.
    let wrong_key = SigningKey::from_bytes(&[9u8; 32]);
    let wrong_verifier = Ed25519Verifier::new(wrong_key.verifying_key().to_bytes()).unwrap();
    let err = wrong_verifier.verify(&manifest).unwrap_err();
    assert_eq!(err.code, ErrorCode::Esignature);
}

#[test]
fn installer_fail_closed_default_and_unsigned_opt_in() {
    let td = TempDir::new("installer-failclosed");
    let root = td.path().join("modules");
    let src = td.path().join("pkg");
    write_package(&src, valid_manifest("zora.example.unsigned"), &[("f.txt", b"x")]);
    let fail = PackageInstaller::new(&root)
        .install_from_dir(&src, |_| Ok(()))
        .unwrap_err();
    assert_eq!(fail.code, ErrorCode::Esignature);
    assert!(fail.message.contains("unsigned"));
    assert!(!root.join("zora.example.unsigned").exists());

    let ok = PackageInstaller::new(&root)
        .allow_unsigned(true)
        .install_from_dir(&src, |_| Ok(()))
        .unwrap();
    assert_eq!(ok.id, "zora.example.unsigned");
}

#[test]
fn installer_rejects_symlinks_non_utf8_and_oversize_files() {
    let td = TempDir::new("installer-hardening");
    let root = td.path().join("modules");
    let installer = PackageInstaller::new(&root).allow_unsigned(true);
    let id = "zora.example.bad";

    // Symlink inside package source is rejected before staging.
    let src_link = td.path().join("pkg-link");
    write_package(&src_link, valid_manifest(id), &[("ok.txt", b"ok")]);
    symlink("/etc/passwd", src_link.join("evil-link")).unwrap();
    let err = installer.install_from_dir(&src_link, |_| Ok(())).unwrap_err();
    assert!(err.message.contains("symlink"), "{err}");
    assert!(!root.join(id).exists());

    // Oversized regular file exceeds per-file cap without unbounded read.
    let src_big = td.path().join("pkg-big");
    let mut manifest = valid_manifest(id);
    manifest.sha256 = "a".repeat(64);
    fs::create_dir_all(&src_big).unwrap();
    fs::write(
        src_big.join("manifest.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    let big = fs::File::create(src_big.join("big.bin")).unwrap();
    big.set_len(PACKAGE_MAX_FILE_BYTES + 1).unwrap();
    let err = installer.install_from_dir(&src_big, |_| Ok(())).unwrap_err();
    assert!(err.message.contains("cap"), "{err}");
    assert!(!root.join(id).exists());

    // Non-UTF-8 entry name rejected instead of lossy conversion where the
    // filesystem permits such names (Linux); raw backslash name is always rejected.
    let src_utf = td.path().join("pkg-utf");
    fs::create_dir_all(&src_utf).unwrap();
    fs::write(
        src_utf.join("manifest.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    let bad_name = OsString::from_vec(vec![b'b', b'a', b'd', 0xff]);
    if fs::write(src_utf.join(bad_name), b"x").is_ok() {
        let err = installer.install_from_dir(&src_utf, |_| Ok(())).unwrap_err();
        assert!(err.message.contains("UTF-8"), "{err}");
    }
    let src_bs = td.path().join("pkg-backslash");
    fs::create_dir_all(&src_bs).unwrap();
    fs::write(
        src_bs.join("manifest.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    fs::write(src_bs.join("bad\\name"), b"x").unwrap();
    let err = installer.install_from_dir(&src_bs, |_| Ok(())).unwrap_err();
    assert!(err.message.contains("separator"), "{err}");

    // Digest binds executable bit and rejects duplicate keys.
    let plain =
        package_sha256(&[("a".into(), b"x".to_vec(), 0o644)]).unwrap();
    let exec =
        package_sha256(&[("a".into(), b"x".to_vec(), 0o755)]).unwrap();
    assert_ne!(plain, exec);
    let dup = package_sha256(&[
        ("a".into(), b"x".to_vec(), 0o644),
        ("a".into(), b"y".to_vec(), 0o644),
    ])
    .unwrap_err();
    assert_eq!(dup.code, ErrorCode::Einval);
}

#[test]
fn supervisor_backoff_caps_at_60s_and_trips_breaker_after_5_crashes_in_120s() {
    let policy = SupervisorPolicy {
        circuit_breaker_crashes: 10,
        ..SupervisorPolicy::default()
    };
    let mut sup = Supervisor::new(policy);
    let delays: Vec<u64> = (0..8)
        .map(|i| match sup.record_crash(i as u64) {
            SupervisorDecision::RestartAfter { delay_secs, .. } => delay_secs,
            other => panic!("unexpected decision: {other:?}"),
        })
        .collect();
    assert_eq!(delays, vec![1, 2, 4, 8, 16, 32, 60, 60]);
    sup.record_healthy();
    assert_eq!(
        sup.record_crash(100),
        SupervisorDecision::RestartAfter {
            delay_secs: 1,
            crashes_in_window: 9
        }
    );

    let mut sup = Supervisor::default();
    for t in [0, 10, 20, 30] {
        assert!(matches!(
            sup.record_crash(t),
            SupervisorDecision::RestartAfter { .. }
        ));
    }
    let tripped = sup.record_crash(40);
    assert_eq!(
        tripped,
        SupervisorDecision::CircuitOpen {
            crashes_in_window: 5,
            window_secs: 120
        }
    );
    assert!(sup.is_tripped());
    assert_eq!(sup.crashes_in_window(40), 5);
    assert_eq!(sup.crashes_in_window(161), 0);
    // Breaker is sticky even after the original window ages out.
    assert!(matches!(
        sup.record_crash(1000),
        SupervisorDecision::CircuitOpen { .. }
    ));
    assert!(sup.is_tripped());
    let clock = MonotonicClock::new();
    let _ = clock.now_secs();

    let mut slow = Supervisor::default();
    for t in [0, 30, 60, 90] {
        assert!(matches!(
            slow.record_crash(t),
            SupervisorDecision::RestartAfter { .. }
        ));
    }
    assert!(matches!(
        slow.record_crash(121),
        SupervisorDecision::RestartAfter { .. }
    ));
    assert!(!slow.is_tripped());
}

#[test]
fn uds_framing_handshake_and_real_tempdir_socket_roundtrip() {
    let req = WireRequest::Read {
        action: "status".to_string(),
        params: json!({"x": 1}),
    };
    let frame = encode_frame(&req).unwrap();
    assert_eq!(frame[..4], ((frame.len() - 4) as u32).to_be_bytes());
    let decoded: WireRequest = decode_frame(&frame[4..]).unwrap();
    assert_eq!(decoded, req);
    let too_big = vec![0u8; MAX_FRAME_BYTES + 1];
    assert!(decode_frame::<WireRequest>(&too_big).is_err());

    let td = TempDir::new("uds");
    let socket = td.path().join("module.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let server = thread::spawn(move || {
        for _ in 0..3 {
            let (mut stream, _) = listener.accept().unwrap();
            let request: WireRequest = read_frame(&mut stream).unwrap();
            let response = match request {
                WireRequest::Hello { protocol } => WireResponse::Hello {
                    protocol,
                    id: "zora.example.probe".to_string(),
                    version: "0.1.0".to_string(),
                    kind: ModuleKind::L2,
                    read_actions: vec!["status".to_string()],
                    write_actions: vec!["ping".to_string()],
                },
                WireRequest::Read { action, .. } if action == "status" => WireResponse::Read {
                    data: json!({"ok": true}),
                },
                WireRequest::Write { action, params } if action == "ping" => {
                    WireResponse::Write {
                        data: json!({"pong": true, "params": params}),
                    }
                }
                WireRequest::Stop => WireResponse::Stop { ok: true },
                _ => WireResponse::Error {
                    code: "EACCES".to_string(),
                    message: "denied".to_string(),
                },
            };
            write_frame(&mut stream, &response).unwrap();
        }
    });

    let mut client = UnixStream::connect(&socket).unwrap();
    let hello = exchange(
        &mut client,
        &WireRequest::Hello {
            protocol: L2_PROTOCOL_VERSION,
        },
    )
    .unwrap();
    assert!(matches!(hello, WireResponse::Hello { .. }));

    let mut client = UnixStream::connect(&socket).unwrap();
    let read = exchange(
        &mut client,
        &WireRequest::Read {
            action: "status".to_string(),
            params: Value::Null,
        },
    )
    .unwrap();
    assert_eq!(read, WireResponse::Read { data: json!({"ok": true}) });

    let mut client = UnixStream::connect(&socket).unwrap();
    let write = exchange(
        &mut client,
        &WireRequest::Write {
            action: "ping".to_string(),
            params: json!({"n": 7}),
        },
    )
    .unwrap();
    assert_eq!(
        write,
        WireResponse::Write {
            data: json!({"pong": true, "params": {"n": 7}})
        }
    );
    server.join().unwrap();

    let (mut a, mut b) = UnixStream::pair().unwrap();
    let sender = thread::spawn(move || {
        write_frame(
            &mut a,
            &WireRequest::Write {
                action: "echo".to_string(),
                params: json!("hi"),
            },
        )
        .unwrap();
    });
    let req: WireRequest = read_frame(&mut b).unwrap();
    assert!(matches!(req, WireRequest::Write { .. }));
    sender.join().unwrap();
}

#[test]
fn uds_requires_explicit_protocol_rejects_zero_len_and_enforces_timeout() {
    // Hello without protocol must fail deserialization (no implicit default).
    let missing_protocol = serde_json::to_vec(&json!({"op": "hello"})).unwrap();
    assert!(decode_frame::<WireRequest>(&missing_protocol).is_err());

    // Zero-length frame is rejected; clean EOF is Ok(None).
    assert!(read_frame_opt::<_, WireRequest>(&mut &[0u8, 0, 0, 0][..]).is_err());
    assert!(read_frame_opt::<_, WireRequest>(&mut &[][..]).unwrap().is_none());
    assert!(read_frame::<_, WireRequest>(&mut &[][..]).is_err());

    // Timeout helper enforces millisecond read/write deadlines.
    let (mut a, _b) = UnixStream::pair().unwrap();
    set_socket_timeouts(&a, 100).unwrap();
    assert!(set_socket_timeouts(&a, 0).is_err());
    let started = Instant::now();
    let err = exchange_with_timeout(&mut a, &WireRequest::Status, 50).unwrap_err();
    assert_eq!(err.code, ErrorCode::Etimedout);
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[test]
fn peer_credentials_linux_or_clean_unsupported_stub_on_macos() {
    let (a, _b) = UnixStream::pair().unwrap();
    if peer_credentials_supported() {
        let cred = peer_credentials(&a).unwrap();
        assert!(cred.pid > 0);
        let wrong_uid = cred.uid.wrapping_add(1);
        let err = verify_peer_credentials(&a, Some(wrong_uid), None).unwrap_err();
        assert_eq!(err.code, ErrorCode::Eacces);
        assert!(verify_peer_credentials(&a, Some(cred.uid), None).is_ok());
    } else {
        let err = peer_credentials(&a).unwrap_err();
        assert_eq!(err.code, ErrorCode::Enosys);
    }
}

#[test]
fn catalog_validation_signing_and_semver_compatibility() {
    let mut artifacts = BTreeMap::new();
    artifacts.insert(
        "x86_64".to_string(),
        CatalogArchArtifact {
            url: "https://github.com/rheatin/zora-modules/releases/download/v0.1.1/zora-mod-ap-ssh-0.1.1-x86_64-musl.tar.gz".to_string(),
            archive_sha256: "b".repeat(64),
            package_sha256: "c".repeat(64),
            size_bytes: 512_000,
            signature: None,
        },
    );
    let mut index = CatalogIndex {
        schema_version: CATALOG_SCHEMA_VERSION,
        generated_at: 1_798_625_000,
        modules: vec![CatalogModule {
            id: "zora.ap.ssh".to_string(),
            name: "AP SSH".to_string(),
            description: "Read-only AP telemetry over SSH".to_string(),
            version: "0.1.1".to_string(),
            kind: ModuleKind::L2,
            scope: ModuleScope::Remote,
            min_zorad_version: Some("4.4.0".to_string()),
            homepage: Some("https://github.com/rheatin/zora-modules".to_string()),
            changelog: Some("Fix KB memory and qca_wlanconfig columns".to_string()),
            artifacts,
            versions: Vec::new(),
        }],
        signature: None,
    };
    assert!(validate_catalog(&index).is_ok());

    // Reject HTTP URL and bad arch.
    let mut bad_http = index.clone();
    bad_http.modules[0].artifacts.get_mut("x86_64").unwrap().url = "http://insecure.example/a.tar.gz".to_string();
    assert!(validate_catalog(&bad_http).is_err());

    let mut bad_arch = index.clone();
    let art = bad_arch.modules[0].artifacts.remove("x86_64").unwrap();
    bad_arch.modules[0].artifacts.insert("mipsel".to_string(), art);
    assert!(validate_catalog(&bad_arch).is_err());

    // Reject unsigned catalog verification.
    let signing_key = SigningKey::from_bytes(&[7u8; 32]);
    let verifier = Ed25519Verifier::new(signing_key.verifying_key().to_bytes()).unwrap();
    assert_eq!(index.verify_signature(&verifier).unwrap_err().code, ErrorCode::Esignature);

    // Real Ed25519 sign + verify + tamper rejection.
    let sig = signing_key.sign(&index.signing_bytes());
    index.signature = Some(hex_encode(&sig.to_bytes()));
    assert!(index.verify_signature(&verifier).is_ok());

    let mut tampered = index.clone();
    tampered.modules[0].version = "9.9.9".to_string();
    assert_eq!(tampered.verify_signature(&verifier).unwrap_err().code, ErrorCode::Esignature);

    // Semver ordering and compatibility checks.
    assert_eq!(compare_semver("0.1.0", "0.1.1"), Some(std::cmp::Ordering::Less));
    assert_eq!(compare_semver("v4.4.0", "4.4.0"), Some(std::cmp::Ordering::Equal));
    assert_eq!(compare_semver("0.2.0-rc1", "0.2.0"), Some(std::cmp::Ordering::Less));
    assert!(is_zorad_compatible("4.4.0", Some("4.4.0")));
    assert!(is_zorad_compatible("4.5.0", Some("4.4.0")));
    assert!(!is_zorad_compatible("4.3.9", Some("4.4.0")));
    assert!(is_zorad_compatible("4.4.0", None));
}

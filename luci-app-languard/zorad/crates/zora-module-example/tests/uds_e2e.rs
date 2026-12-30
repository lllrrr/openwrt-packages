use std::fs;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;

use serde_json::json;
use zora_module::broker::{authorize_admin, authorize_read, authorize_write};
use zora_module::uds::{exchange, WireRequest, WireResponse, L2_PROTOCOL_VERSION};
use zora_module::{ErrorCode, ModuleContext, ZoraModule};
use zora_module_example::{
    example_manifest, handle_request, serve_connection, ExampleModule, MODULE_ID, MODULE_VERSION,
};

static SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!(
            "zora-module-example-test-{}-{n}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn example_manifest_and_l1_lifecycle_are_low_privilege() {
    let manifest = example_manifest();
    assert_eq!(manifest.id, MODULE_ID);
    assert_eq!(manifest.version, MODULE_VERSION);
    manifest.validate().unwrap();
    assert!(authorize_read(&manifest, "probe").is_ok());
    assert_eq!(
        authorize_read(&manifest, "ping").unwrap_err().code,
        ErrorCode::Eacces
    );
    assert!(authorize_write(&manifest, "ping").is_ok());
    assert_eq!(
        authorize_write(&manifest, "status").unwrap_err().code,
        ErrorCode::Eacces
    );
    assert!(authorize_admin(&manifest, "status").is_ok());
    assert!(manifest.allowed_paths.iter().all(|p| !p.contains("..")));

    let mut module = ExampleModule::new();
    let ctx = ModuleContext::new("/nonexistent-module-data", MODULE_ID);
    module.start(&ctx).unwrap();
    module.tick(&ctx).unwrap();
    assert!(module.started());
    assert_eq!(module.ticks(), 1);
    let status = module.read("status", &json!({}), &ctx).unwrap();
    assert_eq!(status["privileged"], json!(false));
    assert_eq!(status["started"], json!(true));
    let probe = module.read("probe", &json!({"hello": "world"}), &ctx).unwrap();
    assert_eq!(probe["secrets_exposed"], json!(false));
    assert_eq!(probe["echo_params"]["hello"], json!("world"));
    let ping = module.write("ping", &json!({"n": 1}), &ctx).unwrap();
    assert_eq!(ping["pong"], json!(true));
    let echo = module.write("echo", &json!("abc"), &ctx).unwrap();
    assert_eq!(echo["echo"], json!("abc"));
    assert_eq!(
        module.read("ping", &json!({}), &ctx).unwrap_err().code,
        ErrorCode::Eacces
    );
    module.stop(&ctx).unwrap();
    assert!(!module.started());
}

#[test]
fn serve_connection_handles_clean_eof_and_ui_uses_csp_postmessage_bridge() {
    let (client, server) = UnixStream::pair().unwrap();
    drop(client);
    let mut module = ExampleModule::new();
    serve_connection(server, &mut module).expect("clean EOF must not be an error");

    let html = include_str!("../ui/index.html");
    assert!(!html.contains("<script>"), "UI must not contain inline scripts");
    assert!(html.contains("src=\"./index.js\""));
    let js = include_str!("../ui/index.js");
    assert!(js.contains("postMessage"));
    assert!(js.contains("zora-module-request"));
    assert!(js.contains("zora-module-response"));
    assert!(js.contains("ev.source !== window.parent"));
    assert!(!js.contains("ZoraModuleUI.request"));
}

#[test]
fn end_to_end_uds_hello_status_read_write_against_example_logic() {
    let td = TempDir::new();
    let socket = td.0.join("example.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let socket_for_server = socket.clone();
    let server = thread::spawn(move || {
        let mut module = ExampleModule::new();
        let ctx = ModuleContext::new(&socket_for_server, MODULE_ID);
        module.start(&ctx).unwrap();
        let (stream, _) = listener.accept().unwrap();
        serve_connection(stream, &mut module).unwrap();
        module.tick(&ctx).unwrap();
    });

    let mut client = UnixStream::connect(&socket).unwrap();
    let hello = exchange(
        &mut client,
        &WireRequest::Hello {
            protocol: L2_PROTOCOL_VERSION,
        },
    )
    .unwrap();
    match hello {
        WireResponse::Hello {
            protocol,
            id,
            version,
            kind,
            read_actions,
            write_actions,
        } => {
            assert_eq!(protocol, L2_PROTOCOL_VERSION);
            assert_eq!(id, MODULE_ID);
            assert_eq!(version, MODULE_VERSION);
            assert_eq!(kind.as_str(), "l2");
            assert!(read_actions.contains(&"probe".to_string()));
            assert!(write_actions.contains(&"ping".to_string()));
        }
        other => panic!("unexpected hello response: {other:?}"),
    }

    let status = exchange(&mut client, &WireRequest::Status).unwrap();
    match status {
        WireResponse::Status { status, details } => {
            assert_eq!(status, "running");
            assert_eq!(details["privileged"], json!(false));
        }
        other => panic!("unexpected status response: {other:?}"),
    }

    let read = exchange(
        &mut client,
        &WireRequest::Read {
            action: "probe".to_string(),
            params: json!({"x": 42}),
        },
    )
    .unwrap();
    match read {
        WireResponse::Read { data } => {
            assert_eq!(data["ok"], json!(true));
            assert_eq!(data["echo_params"]["x"], json!(42));
            assert_eq!(data["secrets_exposed"], json!(false));
        }
        other => panic!("unexpected read response: {other:?}"),
    }

    let write = exchange(
        &mut client,
        &WireRequest::Write {
            action: "ping".to_string(),
            params: json!({"n": 7}),
        },
    )
    .unwrap();
    match write {
        WireResponse::Write { data } => {
            assert_eq!(data["pong"], json!(true));
            assert_eq!(data["params"]["n"], json!(7));
        }
        other => panic!("unexpected write response: {other:?}"),
    }
    let stop = exchange(&mut client, &WireRequest::Stop).unwrap();
    assert_eq!(stop, WireResponse::Stop { ok: true });
    server.join().unwrap();

    // Broker-style server rejects read of declared write action with EACCES.
    let mut module = ExampleModule::new();
    let manifest = module.manifest().clone();
    let response = handle_request(
        &mut module,
        &WireRequest::Read {
            action: "ping".to_string(),
            params: json!({}),
        },
    );
    assert_eq!(response.error_code(), Some(ErrorCode::Eacces));
    let stop = handle_request(&mut module, &WireRequest::Stop);
    assert_eq!(stop, WireResponse::Stop { ok: true });
    assert!(manifest.read_actions.contains(&"status".to_string()));
}

use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    println!("cargo:rustc-check-cfg=cfg(zora_has_ebpf_obj)");
    println!("cargo:rerun-if-env-changed=ZORA_EBPF_OBJ");

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let default_obj = manifest_dir.join("../../ebpf/zora_tcx.bpf.o");
    println!("cargo:rerun-if-changed={}", default_obj.display());

    let candidate = match env::var("ZORA_EBPF_OBJ") {
        Ok(val) if !val.trim().is_empty() => {
            let p = PathBuf::from(val);
            println!("cargo:rerun-if-changed={}", p.display());
            p
        }
        _ => default_obj,
    };

    if let Ok(meta) = fs::metadata(&candidate) {
        if meta.is_file() && meta.len() > 0 {
            let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
            let dst = out_dir.join("zora_tcx.bpf.o");
            fs::copy(&candidate, &dst).unwrap_or_else(|e| {
                panic!(
                    "failed to copy eBPF object {} -> {}: {}",
                    candidate.display(),
                    dst.display(),
                    e
                )
            });
            println!("cargo:rustc-cfg=zora_has_ebpf_obj");
        }
    }
}

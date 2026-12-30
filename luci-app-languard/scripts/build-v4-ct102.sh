#!/bin/sh
# Build Zora v4.0 (zorad) static x86_64-unknown-linux-musl binary + CO-RE eBPF
# inside a cached Docker builder on PVE CT 102 (never commits binaries to git).
#
# Environment overrides:
#   CT102_SSH          SSH destination for CT 102 (default: root@192.168.1.80)
#   CT102_PORT         SSH port for CT 102 (default: 22)
#   BUILDER_DIR        Remote staging root (default: /var/lib/zora-v4-builder)
#   IMAGE_NAME         Docker builder image tag (default: zora-v4-builder:latest)
#   REBUILD_IMAGE      Set to 1 to force docker build (default: 0)
#   BUILD_PROFILE      Cargo profile: release or release-fast (default: release)
#   USE_SCCACHE        Set to 1 to enable sccache compiler cache (default: 1)
#   SCCACHE_CACHE_SIZE Max sccache disk cache size (default: 3G)
#   RUN_CLIPPY         Set to 1 to run cargo clippy --workspace --all-targets (default: 1)
#   SWEEP_DAYS         Prune target artifacts older than N days; 0 disables (default: 7)
#   SKIP_TESTS         Set to 1 to skip cargo test --workspace (default: 0)
#   LOCAL_MODE         Set to 1 when running directly on CT 102 (default: 0)

set -eu

CT102_SSH="${CT102_SSH:-root@192.168.1.80}"
CT102_PORT="${CT102_PORT:-22}"
BUILDER_DIR="${BUILDER_DIR:-/var/lib/zora-v4-builder}"
IMAGE_NAME="${IMAGE_NAME:-zora-v4-builder:latest}"
REBUILD_IMAGE="${REBUILD_IMAGE:-0}"
BUILD_PROFILE="${BUILD_PROFILE:-release}"
USE_SCCACHE="${USE_SCCACHE:-1}"
SCCACHE_CACHE_SIZE="${SCCACHE_CACHE_SIZE:-3G}"
RUN_CLIPPY="${RUN_CLIPPY:-1}"
SWEEP_DAYS="${SWEEP_DAYS:-7}"
SKIP_TESTS="${SKIP_TESTS:-0}"
LOCAL_MODE="${LOCAL_MODE:-0}"

case "${BUILD_PROFILE}" in
    release|release-fast) ;;
    *)
        printf 'error: invalid BUILD_PROFILE=%s (expected release or release-fast)\n' "${BUILD_PROFILE}" >&2
        exit 1
        ;;
esac

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)
SRC_DIR="${REPO_ROOT}/zorad"

if [ ! -d "${SRC_DIR}" ]; then
    printf 'error: missing source directory: %s\n' "${SRC_DIR}" >&2
    exit 1
fi

if [ ! -f "${SRC_DIR}/Dockerfile.builder" ]; then
    printf 'error: missing %s/Dockerfile.builder\n' "${SRC_DIR}" >&2
    exit 1
fi

run_remote() {
    if [ "${LOCAL_MODE}" = "1" ]; then
        sh -eu -c "$1"
    else
        ssh -p "${CT102_PORT}" -o BatchMode=yes -o ConnectTimeout=10 "${CT102_SSH}" "$1"
    fi
}

sync_source() {
    printf '[1/4] Syncing zorad/ -> %s:%s/src/\n' "${CT102_SSH}" "${BUILDER_DIR}"
    run_remote "mkdir -p '${BUILDER_DIR}/src' '${BUILDER_DIR}/out'"

    if [ "${LOCAL_MODE}" = "1" ]; then
        if command -v rsync >/dev/null 2>&1; then
            rsync -az --delete \
                --exclude 'target/' \
                --exclude 'out/' \
                --exclude '*.bpf.o' \
                --exclude 'ebpf/*.o' \
                "${SRC_DIR}/" "${BUILDER_DIR}/src/"
        else
            rm -rf "${BUILDER_DIR}/src"
            mkdir -p "${BUILDER_DIR}/src"
            (cd "${SRC_DIR}" && tar \
                --exclude='./target' \
                --exclude='./out' \
                --exclude='*.bpf.o' \
                -cf - .) | (cd "${BUILDER_DIR}/src" && tar -xf -)
        fi
        return 0
    fi

    if command -v rsync >/dev/null 2>&1 && run_remote "command -v rsync >/dev/null 2>&1"; then
        rsync -az --delete \
            -e "ssh -p ${CT102_PORT} -o BatchMode=yes -o ConnectTimeout=10" \
            --exclude 'target/' \
            --exclude 'out/' \
            --exclude '*.bpf.o' \
            --exclude 'ebpf/*.o' \
            "${SRC_DIR}/" "${CT102_SSH}:${BUILDER_DIR}/src/"
    else
        run_remote "rm -rf '${BUILDER_DIR}/src' && mkdir -p '${BUILDER_DIR}/src'"
        (cd "${SRC_DIR}" && tar \
            --exclude='./target' \
            --exclude='./out' \
            --exclude='*.bpf.o' \
            -cf - .) \
            | ssh -p "${CT102_PORT}" -o BatchMode=yes -o ConnectTimeout=10 "${CT102_SSH}" \
                "tar -xf - -C '${BUILDER_DIR}/src'"
    fi
}

ensure_builder_image() {
    printf '[2/4] Ensuring Docker builder image %s\n' "${IMAGE_NAME}"
    run_remote "set -eu
        cd '${BUILDER_DIR}/src'
        HASH_FILE='${BUILDER_DIR}/.dockerfile.sha256'
        NEW_HASH=\$(sha256sum Dockerfile.builder | awk '{print \$1}')
        OLD_HASH=\$(cat \"\${HASH_FILE}\" 2>/dev/null || true)
        NEED_BUILD='${REBUILD_IMAGE}'
        if ! docker image inspect '${IMAGE_NAME}' >/dev/null 2>&1; then
            NEED_BUILD=1
        elif [ \"\${NEW_HASH}\" != \"\${OLD_HASH}\" ]; then
            NEED_BUILD=1
        fi
        if [ \"\${NEED_BUILD}\" = '1' ]; then
            docker build -f Dockerfile.builder -t '${IMAGE_NAME}' .
            printf '%s\n' \"\${NEW_HASH}\" > \"\${HASH_FILE}\"
        else
            echo 'Reusing cached builder image (${IMAGE_NAME})'
        fi
        docker volume create zora-cargo-cache >/dev/null
        docker volume create zora-target-cache >/dev/null
        docker volume create zora-sccache-cache >/dev/null
    "
}

run_container_build() {
    printf '[3/4] Compiling CO-RE eBPF, running checks, and building x86_64-unknown-linux-musl (%s)\n' "${BUILD_PROFILE}"
    run_remote "set -eu
        docker run --rm \
            -v '${BUILDER_DIR}/src:/src' \
            -v '${BUILDER_DIR}/out:/out' \
            -v 'zora-cargo-cache:/usr/local/cargo/registry' \
            -v 'zora-target-cache:/work/target' \
            -v 'zora-sccache-cache:/var/cache/sccache' \
            -e CARGO_TARGET_DIR=/work/target \
            -e CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=clang \
            -e CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS='-C link-arg=-fuse-ld=mold' \
            -e CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS='-C target-feature=+crt-static' \
            -e BUILD_PROFILE='${BUILD_PROFILE}' \
            -e USE_SCCACHE='${USE_SCCACHE}' \
            -e SCCACHE_CACHE_SIZE='${SCCACHE_CACHE_SIZE}' \
            -e RUN_CLIPPY='${RUN_CLIPPY}' \
            -e SWEEP_DAYS='${SWEEP_DAYS}' \
            -e SKIP_TESTS='${SKIP_TESTS}' \
            -w /src \
            '${IMAGE_NAME}' \
            sh -eu -c '
                if [ \"\${USE_SCCACHE}\" = \"1\" ]; then
                    export RUSTC_WRAPPER=sccache
                    export CARGO_INCREMENTAL=0
                    export SCCACHE_DIR=/var/cache/sccache
                    export SCCACHE_CACHE_SIZE=\"\${SCCACHE_CACHE_SIZE}\"
                    sccache --start-server >/dev/null 2>&1 || true
                    sccache --zero-stats >/dev/null 2>&1 || true
                fi

                # 1. Compile CO-RE eBPF TCX object (preserve -g BTF; never llvm-strip -g)
                if [ -f ebpf/zora_tcx.bpf.c ]; then
                    echo \"==> Compiling ebpf/zora_tcx.bpf.o (clang -target bpf)\"
                    clang -O2 -g -target bpf -mcpu=v3 -D__TARGET_ARCH_x86 \
                        -I/usr/include -I/usr/include/x86_64-linux-gnu \
                        -c ebpf/zora_tcx.bpf.c -o ebpf/zora_tcx.bpf.o
                    ls -lh ebpf/zora_tcx.bpf.o
                else
                    echo \"error: missing ebpf/zora_tcx.bpf.c\" >&2
                    exit 1
                fi

                # 2. Run workspace unit tests and clippy
                if [ \"\${SKIP_TESTS}\" != \"1\" ]; then
                    echo \"==> Running cargo test --workspace\"
                    cargo test --workspace
                fi
                if [ \"\${RUN_CLIPPY}\" = \"1\" ]; then
                    echo \"==> Running cargo clippy --workspace --all-targets -- -D warnings\"
                    cargo clippy --workspace --all-targets -- -D warnings
                fi

                # 3. Build static x86_64-unknown-linux-musl binary
                echo \"==> Building binary (profile=\${BUILD_PROFILE}, target=x86_64-unknown-linux-musl)\"
                export CC_x86_64_unknown_linux_musl=musl-gcc
                export AR_x86_64_unknown_linux_musl=ar
                cargo build --profile \"\${BUILD_PROFILE}\" --target x86_64-unknown-linux-musl --bin zorad

                # 4. Install stripped artifact, verify static linking, and emit checksum
                BIN=\"/work/target/x86_64-unknown-linux-musl/\${BUILD_PROFILE}/zorad\"
                OUT=\"/out/zorad-x86_64-musl\"
                cp \"\${BIN}\" \"\${OUT}\"
                strip \"\${OUT}\"
                chmod 755 \"\${OUT}\"

                FILE_OUT=\$(file \"\${OUT}\")
                echo \"==> \${FILE_OUT}\"
                case \"\${FILE_OUT}\" in
                    *\"statically linked\"*|*\"static-pie linked\"*) ;;
                    *)
                        echo \"error: binary is not statically linked!\" >&2
                        exit 1
                        ;;
                esac
                if ldd \"\${OUT}\" 2>&1 | grep -q \"=>\"; then
                    echo \"error: dynamic shared libraries detected via ldd!\" >&2
                    ldd \"\${OUT}\" >&2
                    exit 1
                fi

                (cd /out && sha256sum zorad-x86_64-musl > zorad-x86_64-musl.sha256)
                ls -lh \"\${OUT}\" \"\${OUT}.sha256\"
                cat \"\${OUT}.sha256\"

                # 5. Prune stale target build artifacts
                if [ \"\${SWEEP_DAYS}\" -gt 0 ] 2>/dev/null; then
                    echo \"==> Pruning target artifacts older than \${SWEEP_DAYS} days (cargo sweep)\"
                    cargo sweep --time \"\${SWEEP_DAYS}\"
                fi

                # 6. Print sccache stats and cache disk usage
                if [ \"\${USE_SCCACHE}\" = \"1\" ]; then
                    echo \"==> sccache stats\"
                    sccache --show-stats || true
                fi
                echo \"==> Cache disk usage\"
                du -sh /work/target /var/cache/sccache
            '
    "
}

print_summary() {
    printf '[4/4] Build complete on %s\n' "${CT102_SSH}"
    printf '  Artifact : %s/out/zorad-x86_64-musl\n' "${BUILDER_DIR}"
    printf '  Checksum : %s/out/zorad-x86_64-musl.sha256\n' "${BUILDER_DIR}"
    printf '  Deploy   : ssh -p %s %s "scp -P 8622 %s/out/zorad-x86_64-musl root@192.168.1.5:/tmp/zorad"\n' \
        "${CT102_PORT}" "${CT102_SSH}" "${BUILDER_DIR}"
}

sync_source
ensure_builder_image
run_container_build
print_summary

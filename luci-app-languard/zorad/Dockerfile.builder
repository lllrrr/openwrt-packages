# Zora v4.0 (zorad) static musl + CO-RE eBPF builder image
# Base: Ubuntu 24.04 LTS for Clang/LLVM CO-RE BPF + Rust stable x86_64-unknown-linux-musl
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends \
        curl \
        ca-certificates \
        build-essential \
        pkg-config \
        clang \
        llvm \
        lld \
        mold \
        libbpf-dev \
        linux-libc-dev \
        musl-tools \
        file \
    && rm -rf /var/lib/apt/lists/*

# Install Rust stable + clippy + x86_64 musl target into /usr/local so
# persistent registry cache volumes mounted at /usr/local/cargo/registry
# never shadow /usr/local/cargo/bin/cargo.
RUN curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs \
        | sh -s -- -y --default-toolchain stable --profile minimal --component clippy \
    && rustup target add x86_64-unknown-linux-musl

# Install pinned sccache v0.23.0 (musl) with SHA-256 verification
RUN set -eu \
    && SCCACHE_VER="v0.23.0" \
    && SCCACHE_TAR="sccache-${SCCACHE_VER}-x86_64-unknown-linux-musl.tar.gz" \
    && SCCACHE_SHA256="14a7dbbc66390341a5107c442d01e2c79b384d9730eaa5e480c7fbb75133fecb" \
    && mkdir -p /tmp/sccache-dl \
    && curl -fsSL "https://github.com/mozilla/sccache/releases/download/${SCCACHE_VER}/${SCCACHE_TAR}" \
        -o "/tmp/sccache-dl/${SCCACHE_TAR}" \
    && printf '%s  %s\n' "${SCCACHE_SHA256}" "/tmp/sccache-dl/${SCCACHE_TAR}" | sha256sum -c - \
    && tar -xzf "/tmp/sccache-dl/${SCCACHE_TAR}" -C /tmp/sccache-dl \
    && cp "/tmp/sccache-dl/sccache-${SCCACHE_VER}-x86_64-unknown-linux-musl/sccache" /usr/local/bin/sccache \
    && chmod 755 /usr/local/bin/sccache \
    && rm -rf /tmp/sccache-dl

# Install cargo-sweep v0.8.0 and purge build/registry caches to keep image compact
RUN cargo install --locked cargo-sweep --version 0.8.0 \
    && rm -rf /usr/local/cargo/registry/cache /usr/local/cargo/registry/src /tmp/*

ENV SCCACHE_DIR=/var/cache/sccache \
    SCCACHE_CACHE_SIZE=3G \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=clang \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUSTFLAGS="-C link-arg=-fuse-ld=mold" \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-C target-feature=+crt-static"

RUN rustc --version \
    && cargo --version \
    && clang --version \
    && mold --version \
    && sccache --version \
    && cargo sweep --version

WORKDIR /src

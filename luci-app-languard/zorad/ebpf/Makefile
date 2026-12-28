# Build Zora v4 CO-RE TCX eBPF object (supports ARCH=x86 and ARCH=arm64)
CLANG ?= clang
ARCH ?= x86
OUT ?= zora_tcx.bpf.o

ifeq ($(ARCH),arm64)
  DEB_ARCH := aarch64
else ifeq ($(ARCH),x86)
  DEB_ARCH := x86_64
else
  $(error Unsupported ARCH=$(ARCH); expected x86 or arm64)
endif

CFLAGS := -O2 -g -Wall -Wextra \
          -target bpf -mcpu=v3 \
          -D__TARGET_ARCH_$(ARCH) \
          -I/usr/include/$(DEB_ARCH)-linux-gnu

.PHONY: all clean

all: $(OUT)

$(OUT): zora_tcx.bpf.c
	$(CLANG) $(CFLAGS) -c $< -o $@

clean:
	rm -f $(OUT) zora_tcx.bpf.o

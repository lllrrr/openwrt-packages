#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""
lucky2lumen.py — Lossless Lucky Backup (.zip / .lkcf / directory / .json) -> Lumen (.tar.gz) Converter

Zero third-party dependencies (100% pure Python 3 standard library):
  - Built-in FIPS-197 AES-256-CBC + PKCS#7 engine decrypts Lucky 2.13+ `.lkcf` files natively.
  - Built-in ASN.1 DER X.509 parser extracts CN, Issuer, Validity (notBefore/notAfter/days_left/days_elapsed),
    and SubjectAltName (SAN) domains without requiring `cryptography` or `openssl`.
  - Migrates Global config, DDNS (22 cloud providers + Callback templates), SSL Certificates (ACME + PEMs),
    Reverse Proxy rules (HTTPS/HTTP, IPv6/IPv4/Dual, sub-paths, redirects, Basic Auth, $backend, ACLs),
    and Port Forwarding rules (IPv6->IPv4 splice, Dual->IPv4, pure-nftables IPv4 DNAT & IPv6, ACLs).
  - Outputs a POSIX ustar `.tar.gz` archive ready for LuCI -> Lumen -> 服务与维护 -> 恢复备份 (.tar.gz)
    or `/usr/libexec/lumen/lumen-ctl import-backup <file.tar.gz>`.

Usage:
  python3 lucky2lumen.py lucky_backup.zip
  python3 lucky2lumen.py lucky_backup.zip -o lumen-backup.tar.gz
  python3 lucky2lumen.py lucky_backup.zip --dry-run --print-uci
"""

from __future__ import annotations

import argparse
import base64
import calendar
import datetime as dt
import io
import ipaddress
import json
import os
import re
import sys
import tarfile
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlparse


# ==============================================================================
# 1. Pure-Python FIPS-197 AES-256-CBC + PKCS#7 Decryptor
# ==============================================================================

_AES_SBOX = [
    0x63, 0x7C, 0x77, 0x7B, 0xF2, 0x6B, 0x6F, 0xC5, 0x30, 0x01, 0x67, 0x2B, 0xFE, 0xD7, 0xAB, 0x76,
    0xCA, 0x82, 0xC9, 0x7D, 0xFA, 0x59, 0x47, 0xF0, 0xAD, 0xD4, 0xA2, 0xAF, 0x9C, 0xA4, 0x72, 0xC0,
    0xB7, 0xFD, 0x93, 0x26, 0x36, 0x3F, 0xF7, 0xCC, 0x34, 0xA5, 0xE5, 0xF1, 0x71, 0xD8, 0x31, 0x15,
    0x04, 0xC7, 0x23, 0xC3, 0x18, 0x96, 0x05, 0x9A, 0x07, 0x12, 0x80, 0xE2, 0xEB, 0x27, 0xB2, 0x75,
    0x09, 0x83, 0x2C, 0x1A, 0x1B, 0x6E, 0x5A, 0xA0, 0x52, 0x3B, 0xD6, 0xB3, 0x29, 0xE3, 0x2F, 0x84,
    0x53, 0xD1, 0x00, 0xED, 0x20, 0xFC, 0xB1, 0x5B, 0x6A, 0xCB, 0xBE, 0x39, 0x4A, 0x4C, 0x58, 0xCF,
    0xD0, 0xEF, 0xAA, 0xFB, 0x43, 0x4D, 0x33, 0x85, 0x45, 0xF9, 0x02, 0x7F, 0x50, 0x3C, 0x9F, 0xA8,
    0x51, 0xA3, 0x40, 0x8F, 0x92, 0x9D, 0x38, 0xF5, 0xBC, 0xB6, 0xDA, 0x21, 0x10, 0xFF, 0xF3, 0xD2,
    0xCD, 0x0C, 0x13, 0xEC, 0x5F, 0x97, 0x44, 0x17, 0xC4, 0xA7, 0x7E, 0x3D, 0x64, 0x5D, 0x19, 0x73,
    0x60, 0x81, 0x4F, 0xDC, 0x22, 0x2A, 0x90, 0x88, 0x46, 0xEE, 0xB8, 0x14, 0xDE, 0x5E, 0x0B, 0xDB,
    0xE0, 0x32, 0x3A, 0x0A, 0x49, 0x06, 0x24, 0x5C, 0xC2, 0xD3, 0xAC, 0x62, 0x91, 0x95, 0xE4, 0x79,
    0xE7, 0xC8, 0x37, 0x6D, 0x8D, 0xD5, 0x4E, 0xA9, 0x6C, 0x56, 0xF4, 0xEA, 0x65, 0x7A, 0xAE, 0x08,
    0xBA, 0x78, 0x25, 0x2E, 0x1C, 0xA6, 0xB4, 0xC6, 0xE8, 0xDD, 0x74, 0x1F, 0x4B, 0xBD, 0x8B, 0x8A,
    0x70, 0x3E, 0xB5, 0x66, 0x48, 0x03, 0xF6, 0x0E, 0x61, 0x35, 0x57, 0xB9, 0x86, 0xC1, 0x1D, 0x9E,
    0xE1, 0xF8, 0x98, 0x11, 0x69, 0xD9, 0x8E, 0x94, 0x9B, 0x1E, 0x87, 0xE9, 0xCE, 0x55, 0x28, 0xDF,
    0x8C, 0xA1, 0x89, 0x0D, 0xBF, 0xE6, 0x42, 0x68, 0x41, 0x99, 0x2D, 0x0F, 0xB0, 0x54, 0xBB, 0x16,
]
_AES_INV_SBOX = [0] * 256
for _idx, _val in enumerate(_AES_SBOX):
    _AES_INV_SBOX[_val] = _idx


def _gf_mul(a: int, b: int) -> int:
    p = 0
    for _ in range(8):
        if b & 1:
            p ^= a
        hi = a & 0x80
        a = (a << 1) & 0xFF
        if hi:
            a ^= 0x1B
        b >>= 1
    return p


_MUL9 = [_gf_mul(x, 9) for x in range(256)]
_MUL11 = [_gf_mul(x, 11) for x in range(256)]
_MUL13 = [_gf_mul(x, 13) for x in range(256)]
_MUL14 = [_gf_mul(x, 14) for x in range(256)]


def _aes256_expand_key(key: bytes) -> List[List[int]]:
    if len(key) != 32:
        raise ValueError("AES-256 key must be 32 bytes")
    w: List[List[int]] = [list(key[i : i + 4]) for i in range(0, 32, 4)]
    rcon = 1
    for i in range(8, 60):
        temp = list(w[i - 1])
        if i % 8 == 0:
            temp = [_AES_SBOX[temp[1]] ^ rcon, _AES_SBOX[temp[2]], _AES_SBOX[temp[3]], _AES_SBOX[temp[0]]]
            rcon = _gf_mul(rcon, 2)
        elif i % 8 == 4:
            temp = [_AES_SBOX[b] for b in temp]
        w.append([w[i - 8][j] ^ temp[j] for j in range(4)])
    round_keys: List[List[int]] = []
    for r in range(15):
        rk: List[int] = []
        for c in range(4):
            rk.extend(w[r * 4 + c])
        round_keys.append(rk)
    return round_keys


def _aes256_decrypt_block(block: bytes, rks: List[List[int]]) -> bytes:
    s = [block[i] ^ rks[14][i] for i in range(16)]
    for r in range(13, 0, -1):
        s = [
            _AES_INV_SBOX[s[0]],  _AES_INV_SBOX[s[13]], _AES_INV_SBOX[s[10]], _AES_INV_SBOX[s[7]],
            _AES_INV_SBOX[s[4]],  _AES_INV_SBOX[s[1]],  _AES_INV_SBOX[s[14]], _AES_INV_SBOX[s[11]],
            _AES_INV_SBOX[s[8]],  _AES_INV_SBOX[s[5]],  _AES_INV_SBOX[s[2]],  _AES_INV_SBOX[s[15]],
            _AES_INV_SBOX[s[12]], _AES_INV_SBOX[s[9]],  _AES_INV_SBOX[s[6]],  _AES_INV_SBOX[s[3]],
        ]
        rk = rks[r]
        s = [s[i] ^ rk[i] for i in range(16)]
        ns = [0] * 16
        for c in range(0, 16, 4):
            a0, a1, a2, a3 = s[c], s[c + 1], s[c + 2], s[c + 3]
            ns[c]     = _MUL14[a0] ^ _MUL11[a1] ^ _MUL13[a2] ^ _MUL9[a3]
            ns[c + 1] = _MUL9[a0]  ^ _MUL14[a1] ^ _MUL11[a2] ^ _MUL13[a3]
            ns[c + 2] = _MUL13[a0] ^ _MUL9[a1]  ^ _MUL14[a2] ^ _MUL11[a3]
            ns[c + 3] = _MUL11[a0] ^ _MUL13[a1] ^ _MUL9[a2]  ^ _MUL14[a3]
        s = ns
    s = [
        _AES_INV_SBOX[s[0]],  _AES_INV_SBOX[s[13]], _AES_INV_SBOX[s[10]], _AES_INV_SBOX[s[7]],
        _AES_INV_SBOX[s[4]],  _AES_INV_SBOX[s[1]],  _AES_INV_SBOX[s[14]], _AES_INV_SBOX[s[11]],
        _AES_INV_SBOX[s[8]],  _AES_INV_SBOX[s[5]],  _AES_INV_SBOX[s[2]],  _AES_INV_SBOX[s[15]],
        _AES_INV_SBOX[s[12]], _AES_INV_SBOX[s[9]],  _AES_INV_SBOX[s[6]],  _AES_INV_SBOX[s[3]],
    ]
    rk0 = rks[0]
    return bytes(s[i] ^ rk0[i] for i in range(16))


def aes256_cbc_decrypt_pkcs7(key: bytes, iv: bytes, ciphertext: bytes) -> bytes:
    if not ciphertext or len(ciphertext) % 16 != 0:
        raise ValueError("Invalid AES-CBC ciphertext length")
    rks = _aes256_expand_key(key)
    out = bytearray()
    prev = iv
    for off in range(0, len(ciphertext), 16):
        blk = ciphertext[off : off + 16]
        dec = _aes256_decrypt_block(blk, rks)
        out.extend(dec[i] ^ prev[i] for i in range(16))
        prev = blk
    pad = out[-1]
    if pad < 1 or pad > 16 or any(b != pad for b in out[-pad:]):
        raise ValueError("Invalid PKCS#7 padding in .lkcf file")
    return bytes(out[:-pad])


def decrypt_lkcf_bytes(raw: bytes) -> Dict[str, Any]:
    """Decode Lucky .lkcf (0x01 + 32B AES-256 key + 16B IV + AES-256-CBC PKCS#7 JSON) or plain JSON."""
    stripped = raw.lstrip(b"\xef\xbb\xbf \t\r\n")
    if stripped.startswith(b"{"):
        return json.loads(stripped.decode("utf-8"))
    if len(raw) < 65 or raw[0] != 0x01:
        raise ValueError(f"Unsupported .lkcf header (len={len(raw)})")
    pt = aes256_cbc_decrypt_pkcs7(raw[1:33], raw[33:49], raw[49:])
    return json.loads(pt.decode("utf-8"))


# ==============================================================================
# 2. Pure-Python ASN.1 DER X.509 Certificate Metadata Parser
# ==============================================================================

_PEM_DASH = "-" * 5


def _der_read_tlv(buf: bytes, off: int = 0) -> Tuple[int, bytes, int]:
    if off >= len(buf):
        raise ValueError("Truncated DER buffer")
    tag = buf[off]
    off += 1
    if off >= len(buf):
        raise ValueError("Truncated DER length")
    first = buf[off]
    off += 1
    if first < 0x80:
        length = first
    else:
        nbytes = first & 0x7F
        if nbytes == 0 or off + nbytes > len(buf):
            raise ValueError("Invalid DER length")
        length = int.from_bytes(buf[off : off + nbytes], "big")
        off += nbytes
    if off + length > len(buf):
        raise ValueError("DER value exceeds buffer")
    return tag, buf[off : off + length], off + length


def _der_iter_children(buf: bytes) -> List[Tuple[int, bytes]]:
    items: List[Tuple[int, bytes]] = []
    off = 0
    while off < len(buf):
        tag, val, off = _der_read_tlv(buf, off)
        items.append((tag, val))
    return items


def _der_extract_cn(name_seq: bytes) -> str:
    # OID 2.5.4.3 (commonName) = 06 03 55 04 03
    oid_cn = b"\x55\x04\x03"
    for _, rdn_set in _der_iter_children(name_seq):
        for _, atv_seq in _der_iter_children(rdn_set):
            parts = _der_iter_children(atv_seq)
            if len(parts) >= 2 and parts[0][0] == 0x06 and parts[0][1] == oid_cn:
                return parts[1][1].decode("utf-8", errors="replace").strip()
    return ""


def _der_parse_asn1_time(tag: int, raw: bytes) -> Tuple[int, str]:
    s = raw.decode("ascii", errors="replace").strip()
    if tag == 0x17:  # UTCTime: YYMMDDHHMMSSZ
        yy = int(s[0:2])
        year = (2000 + yy) if yy < 50 else (1900 + yy)
        s_full = f"{year:04d}{s[2:]}"
    else:  # GeneralizedTime: YYYYMMDDHHMMSSZ
        s_full = s
    s_clean = s_full.rstrip("Z")[:14]
    parsed = dt.datetime.strptime(s_clean, "%Y%m%d%H%M%S")
    epoch = int(calendar.timegm(parsed.timetuple()))
    return epoch, parsed.strftime("%Y-%m-%d %H:%M:%S UTC")


def _der_extract_sans(ext_explicit: bytes) -> List[str]:
    # OID 2.5.29.17 (subjectAltName) = 06 03 55 1d 11
    oid_san = b"\x55\x1d\x11"
    sans: List[str] = []
    _, ext_seq, _ = _der_read_tlv(ext_explicit, 0)
    for _, ext_item in _der_iter_children(ext_seq):
        parts = _der_iter_children(ext_item)
        if len(parts) >= 2 and parts[0][0] == 0x06 and parts[0][1] == oid_san:
            octet_val = parts[-1][1]
            _, gn_seq, _ = _der_read_tlv(octet_val, 0)
            for gn_tag, gn_val in _der_iter_children(gn_seq):
                if gn_tag == 0x82:  # [2] dNSName (IA5String)
                    d = gn_val.decode("ascii", errors="ignore").strip().lower()
                    if d and d not in sans:
                        sans.append(d)
    return sans


def inspect_x509_pem(fullchain_pem: str, fallback_domains: List[str]) -> Dict[str, Any]:
    now = int(time.time())
    info: Dict[str, Any] = {
        "ok": True,
        "cn": fallback_domains[0] if fallback_domains else "",
        "issuer": "Let's Encrypt",
        "not_before_str": "",
        "not_after_str": "",
        "not_before": 0,
        "not_after": 0,
        "days_left": 90,
        "days_elapsed": 0,
        "domains": list(fallback_domains),
    }

    begin_marker = _PEM_DASH + "BEGIN CERTIFICATE" + _PEM_DASH
    end_marker = _PEM_DASH + "END CERTIFICATE" + _PEM_DASH
    b_idx = fullchain_pem.find(begin_marker)
    e_idx = fullchain_pem.find(end_marker)
    if b_idx < 0 or e_idx <= b_idx:
        info["ok"] = False
        return info

    b64_body = re.sub(r"\s+", "", fullchain_pem[b_idx + len(begin_marker) : e_idx])
    try:
        der = base64.b64decode(b64_body)
        _, cert_seq, _ = _der_read_tlv(der, 0)
        cert_parts = _der_iter_children(cert_seq)
        tbs_fields = _der_iter_children(cert_parts[0][1])

        idx = 0
        if tbs_fields and tbs_fields[0][0] == 0xA0:  # [0] EXPLICIT Version
            idx = 1
        # serial (idx), signature (idx+1), issuer (idx+2), validity (idx+3), subject (idx+4), spki (idx+5)
        issuer_cn = _der_extract_cn(tbs_fields[idx + 2][1])
        val_children = _der_iter_children(tbs_fields[idx + 3][1])
        nb, nb_str = _der_parse_asn1_time(val_children[0][0], val_children[0][1])
        na, na_str = _der_parse_asn1_time(val_children[1][0], val_children[1][1])
        subj_cn = _der_extract_cn(tbs_fields[idx + 4][1])

        sans: List[str] = []
        for f_tag, f_val in tbs_fields[idx + 6 :]:
            if f_tag == 0xA3:
                sans = _der_extract_sans(f_val)

        if subj_cn:
            info["cn"] = subj_cn
        if issuer_cn:
            info["issuer"] = issuer_cn
        info["not_before"] = nb
        info["not_before_str"] = nb_str
        info["not_after"] = na
        info["not_after_str"] = na_str
        info["days_left"] = int((na - now) // 86400) if na > 0 else -1
        info["days_elapsed"] = int((now - nb) // 86400) if (nb > 0 and now >= nb) else 0
        if sans:
            info["domains"] = sans
        elif subj_cn and not info["domains"]:
            info["domains"] = [subj_cn.lower()]
    except Exception as exc:
        info["ok"] = False
        info["last_error"] = f"X.509 parse error: {exc}"

    return info


# ==============================================================================
# 3. Provider, Domain & Network Normalization Helpers
# ==============================================================================

DEFAULT_CUSTOM_SUFFIXES = [
    "com.cn", "net.cn", "org.cn", "gov.cn",
    "eu.org", "dpdns.org", "us.kg", "nyc.mn",
]

DNS_PROVIDER_MAP: Dict[str, str] = {
    "cloudflare": "cloudflare",
    "cf": "cloudflare",
    "alidns": "alidns",
    "aliyun": "alidns",
    "alibaba": "alidns",
    "alibabacloud": "alidns",
    "tencentcloud": "tencentcloud",
    "tencentcloudv3": "tencentcloud",
    "tencent": "tencentcloud",
    "qcloud": "tencentcloud",
    "dnspod": "dnspod",
    "dnspodcn": "dnspod",
    "dnspod_cn": "dnspod",
    "dnspodcom": "dnspod_com",
    "dnspod_com": "dnspod_com",
    "dnspodintl": "dnspod_com",
    "huaweicloud": "huaweicloud",
    "huawei": "huaweicloud",
    "hwcloud": "huaweicloud",
    "baiducloud": "baiducloud",
    "baidu": "baiducloud",
    "bcd": "baiducloud",
    "jdcloud": "jdcloud",
    "jingdong": "jdcloud",
    "volcengine": "volcengine",
    "ttdns": "volcengine",
    "bytedance": "volcengine",
    "edgeone": "edgeone",
    "teo": "edgeone",
    "dnsla": "dnsla",
    "dns.la": "dnsla",
    "westcn": "westcn",
    "west": "westcn",
    "west.cn": "westcn",
    "desec": "desec",
    "desec.io": "desec",
    "dynadot": "dynadot",
    "dynv6": "dynv6",
    "namedotcom": "namedotcom",
    "namecom": "namedotcom",
    "name.com": "namedotcom",
    "namesilo": "namesilo",
    "porkbun": "porkbun",
    "spaceship": "spaceship",
    "vercel": "vercel",
    "godaddy": "godaddy",
    "freemyip": "freemyip",
    "callback": "callback",
    "webhook": "callback",
    "custom": "callback",
}


def map_dns_provider(raw_name: str, allow_callback: bool = True) -> Tuple[Optional[str], str]:
    clean = (raw_name or "").strip().lower()
    collapsed = re.sub(r"[\s_-]+", "", clean)
    mapped = DNS_PROVIDER_MAP.get(clean) or DNS_PROVIDER_MAP.get(collapsed)
    if mapped == "callback" and not allow_callback:
        return None, raw_name
    return mapped, raw_name


def normalize_domain_and_path(raw: str) -> Tuple[str, str]:
    s = (raw or "").strip()
    if not s:
        return "", "/"
    if "://" in s:
        u = urlparse(s)
        host = u.hostname or ""
        path = u.path or "/"
    else:
        slash = s.find("/")
        if slash >= 0:
            host, path = s[:slash], s[slash:]
        else:
            host, path = s, "/"
        if host.startswith("[") and "]" in host:
            host = host[1 : host.index("]")]
        elif host.count(":") == 1:
            host = host.split(":", 1)[0]

    host = host.strip().rstrip(".").lower()
    if not path.startswith("/"):
        path = "/" + path
    return host, path


def normalize_iface_name(raw_if: str, default_if: str) -> str:
    s = (raw_if or "").strip()
    if not s:
        return default_if
    return "lan" if s == "br-lan" else s


def pick_clean_probe_url(raw_urls: Any, family: int) -> str:
    fallback = "6.ipw.cn" if family == 6 else "4.ipw.cn"
    if not raw_urls:
        return fallback
    items = raw_urls if isinstance(raw_urls, list) else str(raw_urls).splitlines()
    for item in items:
        u = str(item or "").strip()
        if not u or ".host" in u:
            continue
        return u
    return fallback


def translate_callback_template(cb: Dict[str, Any]) -> str:
    url = str(cb.get("URL") or "").strip()
    if not url:
        return ""
    method = str(cb.get("Method") or "GET").strip().upper()
    body = str(cb.get("RequestBody") or "").strip()

    def repl_vars(text: str) -> str:
        for k, v in (
            ("#{ipv4Addr}", "{ipv4}"), ("{ipv4Addr}", "{ipv4}"),
            ("#{ipv6Addr}", "{ipv6}"), ("{ipv6Addr}", "{ipv6}"),
            ("#{ip}", "{ip}"),
            ("#{domain}", "{domain}"), ("#{fullDomain}", "{fqdn}"), ("{fullDomain}", "{fqdn}"),
            ("#{subDomain}", "{rr}"), ("{subDomain}", "{rr}"),
            ("#{rootDomain}", "{root}"), ("{rootDomain}", "{root}"),
        ):
            text = text.replace(k, v)
        return text

    url = repl_vars(url)
    body = repl_vars(body)
    if method == "POST":
        return f"POST|{url}|{body}" if body else f"POST|{url}|"
    return url


def decode_pem_field(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    marker = _PEM_DASH + "BEGIN "
    if marker in s:
        pem = s
    else:
        try:
            pem = base64.b64decode(s).decode("utf-8", errors="replace")
        except Exception:
            return ""
    pem = pem.replace("\r\n", "\n").replace("\r", "\n").strip()
    return (pem + "\n") if marker in pem else ""


# ==============================================================================
# 4. IP Filter / CIDR ACL Extraction
# ==============================================================================

def extract_valid_cidrs(raw_items: Any) -> List[str]:
    out: List[str] = []
    if not raw_items:
        return out

    tokens: List[str] = []
    if isinstance(raw_items, str):
        tokens = re.split(r"[\s,;]+", raw_items)
    elif isinstance(raw_items, list):
        for it in raw_items:
            if isinstance(it, str):
                tokens.extend(re.split(r"[\s,;]+", it))
            elif isinstance(it, dict):
                if it.get("Disable") is True or it.get("Enable") is False:
                    continue
                for k in ("IP", "Ip", "ip", "CIDR", "Net", "Address", "Rule"):
                    if it.get(k):
                        tokens.extend(re.split(r"[\s,;]+", str(it[k])))

    for tok in tokens:
        t = tok.strip()
        if not t or t.startswith("#"):
            continue
        try:
            canon = str(ipaddress.ip_network(t, strict=False)) if "/" in t else str(ipaddress.ip_address(t))
            if canon not in out:
                out.append(canon)
        except ValueError:
            continue
    return out


def parse_ipfilter_catalog(ipf_mod: Dict[str, Any]) -> Dict[str, Tuple[str, List[str]]]:
    catalog: Dict[str, Tuple[str, List[str]]] = {}
    if not ipf_mod:
        return catalog

    wl_cidrs = extract_valid_cidrs((ipf_mod.get("WhiteListConfigure") or {}).get("WhiteList"))
    if wl_cidrs:
        catalog["whitelist"] = ("allow", wl_cidrs)

    bl_cidrs = extract_valid_cidrs((ipf_mod.get("BlackListConfigure") or {}).get("BlackList"))
    if bl_cidrs:
        catalog["blacklist"] = ("deny", bl_cidrs)

    for rule in ipf_mod.get("RuleList") or []:
        if not isinstance(rule, dict):
            continue
        rkey = str(rule.get("Key") or "").strip()
        rname = str(rule.get("Name") or "").strip()
        mode = "allow" if rule.get("Action") == 0 else "deny"
        cidrs = extract_valid_cidrs(rule.get("SubRuleList") or rule.get("IPList") or rule.get("List"))
        if cidrs:
            if rkey:
                catalog[rkey] = (mode, cidrs)
            if rname:
                catalog[rname] = (mode, cidrs)
    return catalog


def resolve_rule_acl(
    parent_filter_key: str,
    safe_mode: str,
    inline_white: Any,
    inline_black: Any,
    ipf_catalog: Dict[str, Tuple[str, List[str]]],
) -> Tuple[str, List[str]]:
    if parent_filter_key and parent_filter_key not in ("disable", "none", "off"):
        if parent_filter_key in ipf_catalog:
            return ipf_catalog[parent_filter_key]

    sm = (safe_mode or "").strip().lower()
    if sm in ("whitelist", "allow"):
        cidrs = extract_valid_cidrs(inline_white) or ipf_catalog.get("whitelist", ("allow", []))[1]
        if cidrs:
            return "allow", cidrs
    elif sm in ("blacklist", "deny"):
        cidrs = extract_valid_cidrs(inline_black) or ipf_catalog.get("blacklist", ("deny", []))[1]
        if cidrs:
            return "deny", cidrs

    return "none", []


# ==============================================================================
# 5. UCI Serializer
# ==============================================================================

def uci_quote(val: Any) -> str:
    s = str(val if val is not None else "").replace("\r", " ").replace("\n", " ").strip()
    return "'" + s.replace("'", "'\\''") + "'"


class UciSection:
    def __init__(self, stype: str, name: Optional[str] = None):
        self.stype = stype
        self.name = name
        self.entries: List[Tuple[str, str, Any]] = []

    def opt(self, key: str, val: Any) -> None:
        if val is None or val == "":
            return
        self.entries.append(("option", key, val))

    def opt_keep_empty(self, key: str, val: Any) -> None:
        self.entries.append(("option", key, "" if val is None else val))

    def lst(self, key: str, values: Iterable[Any]) -> None:
        for v in values:
            sv = str(v or "").strip()
            if sv:
                self.entries.append(("list", key, sv))

    def render(self) -> str:
        hdr = f"config {self.stype} {uci_quote(self.name)}" if self.name else f"config {self.stype}"
        lines = [hdr]
        for kind, key, val in self.entries:
            lines.append(f"\t{kind} {key} {uci_quote(val)}")
        return "\n".join(lines) + "\n"


# ==============================================================================
# 6. Lucky Backup Loader & Lossless Converter
# ==============================================================================

def load_lucky_modules(input_path: Path) -> Dict[str, Dict[str, Any]]:
    modules: Dict[str, Dict[str, Any]] = {}

    def ingest_blob(filename: str, raw: bytes) -> None:
        base = os.path.basename(filename)
        if not base or base.startswith(".") or base.startswith("__MACOSX"):
            return
        low = base.lower()
        if not (low.endswith(".lkcf") or low.endswith(".conf") or low.endswith(".json")):
            return
        try:
            obj = decrypt_lkcf_bytes(raw)
        except Exception as exc:
            raise RuntimeError(f"无法解密/解析 {base}: {exc}") from exc
        if not isinstance(obj, dict):
            return
        stem = re.sub(r"\.(lkcf|conf|json)$", "", low)
        if stem.startswith("lucky_"):
            stem = stem[6:]
        modules[stem] = obj

    if input_path.is_dir():
        for root, _, files in os.walk(input_path):
            for fn in sorted(files):
                ingest_blob(fn, (Path(root) / fn).read_bytes())
    elif zipfile.is_zipfile(input_path):
        with zipfile.ZipFile(input_path, "r") as zf:
            for zi in zf.infolist():
                if not zi.is_dir():
                    ingest_blob(zi.filename, zf.read(zi.filename))
    else:
        ingest_blob(input_path.name, input_path.read_bytes())

    if not modules:
        raise RuntimeError(f"在 {input_path} 中未找到任何有效的 Lucky 配置文件 (.lkcf / .conf / .json)")

    if len(modules) == 1 and "ddns" not in modules and "ssl" not in modules:
        mono = next(iter(modules.values()))
        if any(k in mono for k in ("DDNSTaskList", "DDNSConfigureList", "SSLCertficateList", "ReverseProxyRuleList", "PortForwardsRuleList")):
            modules["base"] = mono.get("BaseConfigure") or mono
            modules["ddns"] = {"DDNSConfigure": mono.get("DDNSConfigure") or {}, "DDNSTaskList": mono.get("DDNSTaskList") or mono.get("DDNSConfigureList") or []}
            modules["ssl"] = {"SSLCertficateList": mono.get("SSLCertficateList") or mono.get("SSLCertificateList") or []}
            modules["reverseproxy"] = {"ReverseProxyRuleList": mono.get("ReverseProxyRuleList") or mono.get("ReverseProxyList") or []}
            modules["portforward"] = {"PortForwardsRuleList": mono.get("PortForwardsRuleList") or mono.get("PortForwardsConfigureList") or []}
            modules["ipfilter"] = mono.get("IPFilterConfigure") or {}

    return modules


def extract_basic_auth(sub: Dict[str, Any], parent_rule: Dict[str, Any]) -> str:
    if not sub.get("EnableBasicAuth"):
        return ""
    u = str(sub.get("BasicAuthUser") or "").strip()
    p = str(sub.get("BasicAuthPasswd") or "").strip()
    if u and p:
        return f"{u}:{p}"

    raw_list = str(parent_rule.get("GlobalBasicAuthUserList") or "") if sub.get("UseRuleGlobalAuthSettings") else ""
    if not raw_list:
        raw_list = str(sub.get("BasicAuthUserList") or "")
    for line in raw_list.splitlines():
        ls = line.strip()
        if not ls or ls.startswith("#"):
            continue
        if ":" in ls:
            return ls
        parts = ls.split(None, 1)
        if len(parts) == 2:
            return f"{parts[0]}:{parts[1]}"
    return ""


def convert_lucky_to_lumen(
    modules: Dict[str, Dict[str, Any]],
    keep_lucky_panel: bool = False,
    ddns_interval_override: Optional[int] = None,
    renew_days_override: Optional[int] = None,
    renew_cycle_override: Optional[int] = None,
) -> Dict[str, Any]:
    warnings: List[str] = []
    notes: List[str] = []
    sections: List[UciSection] = []
    cert_files: Dict[str, Tuple[str, str]] = {}
    certs_state: Dict[str, Any] = {}

    base_mod = modules.get("base") or {}
    ddns_mod = modules.get("ddns") or {}
    ssl_mod = modules.get("ssl") or {}
    rp_mod = modules.get("reverseproxy") or {}
    pf_mod = modules.get("portforward") or {}
    ipf_mod = modules.get("ipfilter") or {}

    lucky_admin_port = int(base_mod.get("AdminWebListenPort") or 16601)
    ipf_catalog = parse_ipfilter_catalog(ipf_mod)

    # 1. Global Main Section
    ddns_cfg = ddns_mod.get("DDNSConfigure") or {}
    raw_int = int(ddns_cfg.get("Intervals") or 300)
    if ddns_interval_override is not None:
        ddns_interval = max(1, min(59, ddns_interval_override))
    else:
        ddns_interval = max(1, min(59, round(raw_int / 60))) if raw_int >= 60 else 5

    raw_rdays = int(ssl_mod.get("RenewalThresholdDays") or 30)
    if renew_cycle_override is not None:
        renew_cycle = max(7, min(83, renew_cycle_override))
        renew_days = 90 - renew_cycle
    elif renew_days_override is not None:
        renew_days = max(7, min(83, renew_days_override))
        renew_cycle = 90 - renew_days
    else:
        renew_days = max(7, min(83, raw_rdays))
        renew_cycle = 90 - renew_days

    acme_email = str(ssl_mod.get("ACMEDefaultEmail") or "").strip()
    if not acme_email:
        for c in (ssl_mod.get("SSLCertficateList") or ssl_mod.get("SSLCertificateList") or []):
            em = str((c.get("ExtParams") or {}).get("acmeEmail") or "").strip()
            if em:
                acme_email = em
                break

    suffixes: List[str] = list(DEFAULT_CUSTOM_SUFFIXES)
    all_user_domains: List[str] = []
    for t in (ddns_mod.get("DDNSTaskList") or ddns_mod.get("DDNSConfigureList") or []):
        for r in (t.get("Records") or []):
            fd = str((r.get("SyncRecordData") or {}).get("fullDomainName") or "").strip().lower()
            if fd:
                all_user_domains.append(fd)
        for d in (t.get("Domains") or []):
            if d:
                all_user_domains.append(str(d).strip().lower())
    for sfx in str(ddns_cfg.get("CustomDomainSuffix") or "").splitlines():
        cs = sfx.strip().lstrip(".").lower()
        if cs and "." in cs and cs not in suffixes:
            if any(ud.endswith("." + cs) or ud == cs for ud in all_user_domains):
                suffixes.append(cs)

    sec_main = UciSection("main", "config")
    sec_main.opt("enabled", "1")
    sec_main.opt("ddns_interval", str(ddns_interval))
    sec_main.opt("acme_auto_renew", "1")
    sec_main.opt("acme_renew_cycle", str(renew_cycle))
    sec_main.opt_keep_empty("acme_email", acme_email)
    sec_main.opt("tcp_idle", "300")
    sec_main.opt("udp_idle", "120")
    sec_main.lst("custom_suffix", suffixes)
    sections.append(sec_main)

    # 2. DDNS Tasks
    ddns_summary: List[Dict[str, Any]] = []
    ddns_tasks = ddns_mod.get("DDNSTaskList") or ddns_mod.get("DDNSConfigureList") or []
    ddns_module_enabled = ddns_cfg.get("Enable", True)

    for idx, task in enumerate(ddns_tasks, start=1):
        if not isinstance(task, dict):
            continue
        tname = str(task.get("TaskName") or f"ddns_{idx}").strip()
        tenabled = bool(ddns_module_enabled and task.get("Enable", True))
        dns_info = task.get("DNS") or {}
        prov_code, prov_raw = map_dns_provider(str(dns_info.get("Name") or ""), allow_callback=True)
        if not prov_code:
            warnings.append(f"DDNS [{tname}]: 服务商 '{prov_raw}' 暂不在内置列表，已降级为停用状态以便手动调整")
            prov_code = "cloudflare"
            tenabled = False

        domains: List[str] = []
        ttl_val = 0
        for rec in (task.get("Records") or []):
            if not isinstance(rec, dict) or rec.get("Disable") is True:
                continue
            srd = rec.get("SyncRecordData") or {}
            fqdn = str(srd.get("fullDomainName") or "").strip()
            if not fqdn:
                sub = str(srd.get("SubDomainName") or "").strip()
                root = str(srd.get("DomainName") or "").strip()
                if root:
                    fqdn = f"{sub}.{root}" if (sub and sub != "@") else root
            dom_clean, _ = normalize_domain_and_path(fqdn)
            if dom_clean and dom_clean not in domains:
                domains.append(dom_clean)
            rttl = int(srd.get("ttl") or 0)
            if rttl > 0 and ttl_val == 0:
                ttl_val = rttl

        for d in (task.get("Domains") or []):
            dom_clean, _ = normalize_domain_and_path(str(d))
            if dom_clean and dom_clean not in domains:
                domains.append(dom_clean)

        if not ttl_val:
            try:
                ttl_val = int(task.get("TTL") or 0)
            except ValueError:
                ttl_val = 0
        if ttl_val <= 0:
            ttl_val = 600 if prov_code in ("dnspod", "dnspod_com", "tencentcloud", "alidns", "westcn", "porkbun", "godaddy") else 120

        if "V6QueryIPEnable" in task or "V4QueryIPEnable" in task:
            v6_en = bool(task.get("V6QueryIPEnable", False))
            v4_en = bool(task.get("V4QueryIPEnable", False))
            v6_qtype = str(task.get("V6QueryIPType") or "netInterface")
            v4_qtype = str(task.get("V4QueryIPType") or "netInterface")
            v6_if = normalize_iface_name(str(task.get("V6NetInterface") or ""), "auto")
            v4_if = normalize_iface_name(str(task.get("V4NetInterface") or ""), "wan")
            v6_url = pick_clean_probe_url(task.get("V6QueryUrl"), 6)
            v4_url = pick_clean_probe_url(task.get("V4QueryUrl"), 4)
            v6_cmd = str(task.get("V6GetIPScript") or "").strip()
            v4_cmd = str(task.get("V4GetIPScript") or "").strip()
        else:
            ttype = str(task.get("TaskType") or "IPv6").upper()
            v6_en = "6" in ttype
            v4_en = ("4" in ttype) or (not v6_en)
            gtype = str(task.get("GetType") or "netInterface")
            v6_qtype = v4_qtype = gtype
            v6_if = normalize_iface_name(str(task.get("NetInterface") or ""), "auto")
            v4_if = normalize_iface_name(str(task.get("NetInterface") or ""), "wan")
            v6_url = pick_clean_probe_url(task.get("URL"), 6)
            v4_url = pick_clean_probe_url(task.get("URL"), 4)
            v6_cmd = v4_cmd = str(task.get("GetIPCommand") or "").strip()

        def map_src_type(qt: str) -> str:
            ql = qt.strip().lower()
            if ql == "url":
                return "url"
            if ql in ("cmd", "command", "script"):
                return "cmd"
            return "iface"

        v6_src = map_src_type(v6_qtype)
        v4_src = map_src_type(v4_qtype)

        acc_id = str(dns_info.get("ID") or "").strip()
        acc_sec = str(dns_info.get("Secret") or "").strip()
        ext_param = ""
        if prov_code == "callback":
            ext_param = translate_callback_template(dns_info.get("Callback") or {})
        elif prov_code == "dnspod" and not acc_id and "," in acc_sec:
            acc_id, acc_sec = [x.strip() for x in acc_sec.split(",", 1)]

        sd = UciSection("ddns")
        sd.opt("enabled", "1" if tenabled else "0")
        sd.opt("name", tname)
        sd.opt("provider", prov_code)
        sd.lst("domain", domains)
        sd.opt("api_id", acc_id)
        sd.opt("api_secret", acc_sec)
        sd.opt("ext_param", ext_param)
        sd.opt("ttl", str(ttl_val))
        sd.opt("ipv6_enable", "1" if v6_en else "0")
        sd.opt("ipv6_source", v6_src)
        sd.opt("ipv6_iface", v6_if)
        if v6_src == "url":
            sd.opt("ipv6_url", v6_url)
        elif v6_src == "cmd" and v6_cmd:
            sd.opt("ipv6_cmd", v6_cmd)
        sd.opt("ipv4_enable", "1" if v4_en else "0")
        sd.opt("ipv4_source", v4_src)
        sd.opt("ipv4_iface", v4_if)
        if v4_src == "url":
            sd.opt("ipv4_url", v4_url)
        elif v4_src == "cmd" and v4_cmd:
            sd.opt("ipv4_cmd", v4_cmd)
        sections.append(sd)

        ddns_summary.append({
            "name": tname,
            "enabled": tenabled,
            "provider": prov_code,
            "domains": domains,
            "stacks": [s for s, on in (("AAAA", v6_en), ("A", v4_en)) if on],
        })

    # 3. SSL Certificates
    cert_summary: List[Dict[str, Any]] = []
    raw_certs = ssl_mod.get("SSLCertficateList") or ssl_mod.get("SSLCertificateList") or []
    cert_hdr_token = _PEM_DASH + "BEGIN CERTIFICATE" + _PEM_DASH

    for idx, cert in enumerate(raw_certs, start=1):
        if not isinstance(cert, dict):
            continue
        cid = f"cert_{idx}"
        cname = str(cert.get("Remark") or cid).strip()
        cenabled = bool(cert.get("Enable", True))
        add_from = str(cert.get("AddFrom") or "manual").strip().lower()
        mode = "acme" if add_from == "acme" else "manual"
        extp = cert.get("ExtParams") or {}

        acme_doms: List[str] = []
        for d in (extp.get("acmeDomains") or []):
            dc, _ = normalize_domain_and_path(str(d))
            if dc and dc not in acme_doms:
                acme_doms.append(dc)

        fullchain_pem = decode_pem_field(str(cert.get("CertBase64") or cert.get("CertPem") or ""))
        issuer_pem = decode_pem_field(str(cert.get("IssuerCertificate") or ""))
        privkey_pem = decode_pem_field(str(cert.get("KeyBase64") or cert.get("KeyPem") or ""))

        if fullchain_pem and fullchain_pem.count(cert_hdr_token) == 1 and issuer_pem:
            fullchain_pem = fullchain_pem.rstrip() + "\n" + issuer_pem

        cinfo: Optional[Dict[str, Any]] = None
        if fullchain_pem and privkey_pem:
            cinfo = inspect_x509_pem(fullchain_pem, acme_doms)
            cert_files[cid] = (fullchain_pem, privkey_pem)
            if not acme_doms and cinfo.get("domains"):
                acme_doms = list(cinfo["domains"])

            state_entry = dict(cinfo)
            state_entry["mode"] = mode
            state_entry["updated_at"] = int(time.time())
            certs_state[cid] = state_entry

        sc = UciSection("cert", cid)
        sc.opt("enabled", "1" if cenabled else "0")
        sc.opt("name", cname)
        sc.opt("mode", mode)

        if mode == "acme":
            sc.lst("domain", acme_doms)
            ca_url = str(extp.get("acmeCADirURL") or "").lower()
            sc.opt("ca", "letsencrypt_staging" if "staging" in ca_url else "letsencrypt")
            sc.opt("email", str(extp.get("acmeEmail") or acme_email).strip())

            raw_dns_srv = str(extp.get("acmeDNSServer") or "").strip()
            if not raw_dns_srv or raw_dns_srv.lower() in ("http", "http01", "http-01"):
                sc.opt("challenge", "http01")
            else:
                sc.opt("challenge", "dns01")
                dns_prov, _ = map_dns_provider(raw_dns_srv, allow_callback=False)
                if not dns_prov:
                    warnings.append(f"SSL [{cname}]: ACME DNS 服务商 '{raw_dns_srv}' 未识别，已保留现有证书链，后续续签前请在 LuCI 确认服务商")
                    dns_prov = "cloudflare"
                aid = str(extp.get("acmeDNSID") or "").strip()
                asec = str(extp.get("acmeDNSSecret") or "").strip()
                if dns_prov == "dnspod" and not aid and "," in asec:
                    aid, asec = [x.strip() for x in asec.split(",", 1)]
                sc.opt("dns_provider", dns_prov)
                sc.opt("api_id", aid)
                sc.opt("api_secret", asec)
                sc.opt("dns_wait", "20")

        sections.append(sc)
        cert_summary.append({
            "id": cid,
            "name": cname,
            "mode": mode,
            "domains": (cinfo or {}).get("domains") or acme_doms,
            "days_left": (cinfo or {}).get("days_left"),
            "has_pem": bool(fullchain_pem and privkey_pem),
        })

    # 4. Reverse Proxy Rules
    proxy_summary: List[Dict[str, Any]] = []
    for r_idx, rule in enumerate(rp_mod.get("ReverseProxyRuleList") or [], start=1):
        if not isinstance(rule, dict):
            continue
        rname_parent = str(rule.get("RuleName") or f"proxy_{r_idx}").strip()
        r_enable = bool(rule.get("Enable", True))
        lport = int(rule.get("ListenPort") or 0)
        if lport <= 0 or lport > 65535:
            continue
        tls_on = bool(rule.get("EnableTLS", False))
        open_fw = bool(rule.get("AutoOptionsFirewall", True))
        net = str(rule.get("Network") or "tcp").strip().lower()
        lfam = "ipv6" if "6" in net and "4" not in net else ("ipv4" if "4" in net and "6" not in net else "dual")
        parent_ipf_key = str(rule.get("IPFilterRule") or "disable").strip()

        sub_items: List[Tuple[Dict[str, Any], bool]] = []
        for sub in (rule.get("ProxyList") or []):
            if isinstance(sub, dict):
                sub_items.append((sub, False))
        def_px = rule.get("DefaultProxy")
        if isinstance(def_px, dict) and (def_px.get("Locations") or def_px.get("WebServiceType") == "redirect"):
            sub_items.append((def_px, True))

        for s_idx, (sub, is_default) in enumerate(sub_items, start=1):
            sname = str(sub.get("Remark") or (f"{rname_parent}-default" if is_default else f"{rname_parent}-{s_idx}")).strip()
            s_enable = bool(r_enable and (True if is_default else sub.get("Enable", True)))
            wst = str(sub.get("WebServiceType") or "reverseproxy").strip().lower()
            locs = [str(x).strip() for x in (sub.get("Locations") or []) if str(x).strip()]

            path_groups: Dict[str, List[str]] = {}
            if is_default:
                path_groups["/"] = []
            else:
                for raw_d in (sub.get("Domains") or []):
                    d_clean, p_pfx = normalize_domain_and_path(str(raw_d))
                    path_groups.setdefault(p_pfx, [])
                    if d_clean and d_clean != "*" and d_clean not in path_groups[p_pfx]:
                        path_groups[p_pfx].append(d_clean)
                if not path_groups:
                    path_groups["/"] = []

            acl_mode, acl_cidrs = resolve_rule_acl(
                parent_ipf_key,
                str(sub.get("SafeIPMode") or ""),
                sub.get("WhiteList"),
                sub.get("BlackList"),
                ipf_catalog,
            )
            bauth = extract_basic_auth(sub, rule)

            custom_hdrs: List[str] = []
            for hdr_line in (sub.get("CustomHeaders") or sub.get("RequestHeaders") or []):
                hs = str(hdr_line).strip()
                if ":" in hs:
                    custom_hdrs.append(hs)

            for p_idx, (path_pfx, dom_list) in enumerate(path_groups.items()):
                entry_name = sname if len(path_groups) == 1 else f"{sname}-{p_idx + 1}"
                entry_en = s_enable
                sp = UciSection("proxy")

                if wst in ("redirect", "301", "302"):
                    rtarget = locs[0] if locs else str(sub.get("CustomOutputText") or "{scheme}://{host}{uri}").strip()
                    rtarget = (
                        rtarget.replace("{Host}", "{host}")
                        .replace("$host", "{host}")
                        .replace("{RequestURI}", "{uri}")
                        .replace("$request_uri", "{uri}")
                        .replace("{Scheme}", "{scheme}")
                    )
                    rcode = "302" if wst == "302" or sub.get("RedirectCode") == 302 else "301"
                    sp.opt("enabled", "1" if entry_en else "0")
                    sp.opt("name", entry_name)
                    sp.opt("listen_port", str(lport))
                    sp.opt("listen_family", lfam)
                    sp.opt("tls", "1" if tls_on else "0")
                    if tls_on:
                        sp.opt("cert_id", "-")
                    sp.lst("domain", dom_list)
                    sp.opt("mode", "redirect")
                    sp.opt("redirect_target", rtarget)
                    sp.opt("redirect_code", rcode)
                elif wst == "reverseproxy":
                    if not locs:
                        warnings.append(f"反向代理 [{entry_name}]: 后端地址为空，已跳过")
                        continue
                    burl = locs[0]
                    if len(locs) > 1:
                        warnings.append(f"反向代理 [{entry_name}]: 包含 {len(locs)} 个负载均衡回源地址，已选取首个地址 {burl}")

                    if not keep_lucky_panel and (f":{lucky_admin_port}" in burl or entry_name.lower() == "lucky"):
                        if entry_en:
                            entry_en = False
                            notes.append(f"反向代理 [{entry_name}] 指向原 Lucky 管理端口 ({burl})，已保留配置并默认设为停用")

                    sp.opt("enabled", "1" if entry_en else "0")
                    sp.opt("name", entry_name)
                    sp.opt("listen_port", str(lport))
                    sp.opt("listen_family", lfam)
                    sp.opt("tls", "1" if tls_on else "0")
                    if tls_on:
                        sp.opt("cert_id", "-")
                    sp.lst("domain", dom_list)
                    sp.opt("mode", "proxy")
                    sp.opt("backend_url", burl)
                    if sub.get("UseTargetHost"):
                        sp.opt("host_override", "$backend")
                    sp.opt("tls_insecure", "1" if sub.get("LocationInsecureSkipVerify", True) else "0")
                else:
                    warnings.append(f"反向代理 [{entry_name}]: WebServiceType='{wst}' 在 Lumen 中不支持，已跳过")
                    continue

                sp.opt("path_prefix", path_pfx)
                sp.opt("strip_prefix", "0")
                sp.opt("open_fw", "1" if open_fw else "0")
                sp.opt("acl_mode", acl_mode)
                if acl_mode != "none":
                    sp.opt("acl_action", "403")
                    sp.lst("acl_cidr", acl_cidrs)
                if bauth:
                    sp.opt("basic_auth", bauth)
                if custom_hdrs:
                    sp.lst("custom_header", custom_hdrs)

                sections.append(sp)
                proxy_summary.append({
                    "name": entry_name,
                    "enabled": entry_en,
                    "listen": f"{'HTTPS' if tls_on else 'HTTP'} {lfam}:{lport}",
                    "domains": dom_list or ["*"],
                    "target": locs[0] if locs else "redirect",
                })

    # 5. Port Forwarding Rules
    pf_summary: List[Dict[str, Any]] = []
    pf_cfg = pf_mod.get("PortForwardsConfigure") or {}
    pf_global_en = pf_cfg.get("Enable", True)

    for p_idx, pf in enumerate(pf_mod.get("PortForwardsRuleList") or [], start=1):
        if not isinstance(pf, dict):
            continue
        pname = str(pf.get("Name") or f"portfwd_{p_idx}").strip()
        penabled = bool(pf_global_en and pf.get("Enable", True))
        lports = re.sub(r"\s+", "", str(pf.get("ListenPorts") or ""))
        tports = re.sub(r"\s+", "", str(pf.get("TargetPorts") or ""))
        targets = [str(x).strip() for x in (pf.get("TargetAddressList") or []) if str(x).strip()]
        if not lports or not targets:
            continue

        open_fw = bool(pf.get("OpenFirewallPorts", True))
        opts = pf.get("Options") or {}
        if opts.get("TCPListenTLS") or opts.get("TCPRelayTLS") or opts.get("TCPStreamEncryptionSource") or opts.get("UDPPacketSourceEncryption"):
            warnings.append(f"端口转发 [{pname}]: 原规则启用了私有流加密，已保留规则并默认设为停用")
            penabled = False

        acl_mode, acl_cidrs = resolve_rule_acl(
            "",
            str(opts.get("SafeMode") or ""),
            pf.get("WhiteList") or opts.get("WhiteList"),
            pf.get("BlackList") or opts.get("BlackList"),
            ipf_catalog,
        )

        ftypes = [str(x).strip().lower() for x in (pf.get("ForwardTypes") or ["tcp6"]) if str(x).strip()]
        v6_protos = set()
        v4_protos = set()
        for ft in ftypes:
            p_kind = "udp" if "udp" in ft else "tcp"
            if ft.endswith("6"):
                v6_protos.add(p_kind)
            elif ft.endswith("4"):
                v4_protos.add(p_kind)
            else:
                v6_protos.add(p_kind)
                v4_protos.add(p_kind)

        def fmt_proto(pset: set) -> str:
            return "tcp+udp" if ("tcp" in pset and "udp" in pset) else ("udp" if "udp" in pset else "tcp")

        listen_groups: List[Tuple[str, str]] = []
        if v6_protos and v4_protos:
            if v6_protos == v4_protos:
                listen_groups.append(("dual", fmt_proto(v6_protos)))
            else:
                listen_groups.append(("v6", fmt_proto(v6_protos)))
                listen_groups.append(("v4", fmt_proto(v4_protos)))
        elif v6_protos:
            listen_groups.append(("v6", fmt_proto(v6_protos)))
        elif v4_protos:
            listen_groups.append(("v4", fmt_proto(v4_protos)))

        for t_idx, tip in enumerate(targets):
            target_is_v6 = ":" in tip
            for fam_scope, proto_str in listen_groups:
                if not target_is_v6:
                    modes_to_emit = ["v6_to_v4"] if fam_scope == "v6" else (["dual_to_v4"] if fam_scope == "dual" else ["nft_v4"])
                else:
                    modes_to_emit = ["nft_v6"] if fam_scope == "v6" else (["v4_to_v6"] if fam_scope == "v4" else ["nft_v6", "v4_to_v6"])

                for m_code in modes_to_emit:
                    sfx_parts: List[str] = []
                    if len(targets) > 1:
                        sfx_parts.append(str(t_idx + 1))
                    if len(listen_groups) > 1:
                        sfx_parts.append(fam_scope)
                    if len(modes_to_emit) > 1:
                        sfx_parts.append("v6" if m_code == "nft_v6" else "v4")
                    r_title = f"{pname}-{'-'.join(sfx_parts)}" if sfx_parts else pname

                    spf = UciSection("portfwd")
                    spf.opt("enabled", "1" if penabled else "0")
                    spf.opt("name", r_title)
                    spf.opt("mode", m_code)
                    spf.opt("proto", proto_str)
                    spf.opt("listen_port", lports)
                    spf.opt("target_ip", tip)
                    if tports:
                        spf.opt("target_port", tports)
                    spf.opt("open_fw", "1" if open_fw else "0")
                    spf.opt("acl_mode", acl_mode)
                    if acl_mode != "none":
                        spf.lst("acl_cidr", acl_cidrs)
                    sections.append(spf)

                    pf_summary.append({
                        "name": r_title,
                        "enabled": penabled,
                        "mode": m_code,
                        "proto": proto_str,
                        "listen_port": lports,
                        "target": f"{tip}:{tports or lports}",
                    })

    # 6. Auxiliary Lucky Module Notices
    stun_rules = [r for r in (modules.get("stun", {}).get("StunRuleList") or []) if isinstance(r, dict) and r.get("Enable")]
    if stun_rules:
        warnings.append(f"检测到 {len(stun_rules)} 条启用的 STUN 穿透规则（Lumen 专注公网 IPv6/IPv4 网关转发与反代，不含 STUN 模块）")
    if (modules.get("webdav", {}).get("WebDavConf") or {}).get("Enable"):
        warnings.append("检测到 Lucky 内置 WebDAV 服务处于启用状态（Lumen 不内置存储服务端）")
    if (modules.get("ftpserver", {}).get("FTPServerConf") or {}).get("Enable"):
        warnings.append("检测到 Lucky 内置 FTP 服务处于启用状态（Lumen 不内置 FTP 服务端）")
    wol_list = [w for w in (modules.get("wol", {}).get("DeviceList") or []) if isinstance(w, dict)]
    if wol_list:
        notes.append(f"检测到 {len(wol_list)} 台 WOL 网络唤醒设备（OpenWrt 可使用原生 luci-app-wol 管理）")

    uci_text = "\n".join(sec.render() for sec in sections)
    return {
        "uci_text": uci_text,
        "cert_files": cert_files,
        "certs_state": certs_state,
        "ddns_summary": ddns_summary,
        "cert_summary": cert_summary,
        "proxy_summary": proxy_summary,
        "pf_summary": pf_summary,
        "notes": notes,
        "warnings": warnings,
    }


# ==============================================================================
# 7. Archive Builder (POSIX ustar, Strict 0600/0700 Permissions)
# ==============================================================================

def write_lumen_backup_targz(
    out_path: Path,
    uci_text: str,
    cert_files: Dict[str, Tuple[str, str]],
    certs_state: Dict[str, Any],
) -> int:
    now_ts = int(time.time())
    out_path.parent.mkdir(parents=True, exist_ok=True)

    def add_dir(tf: tarfile.TarFile, rel_dir: str, mode: int = 0o700) -> None:
        ti = tarfile.TarInfo(name=rel_dir.rstrip("/"))
        ti.type = tarfile.DIRTYPE
        ti.mode = mode
        ti.uid = 0
        ti.gid = 0
        ti.uname = "root"
        ti.gname = "root"
        ti.mtime = now_ts
        tf.addfile(ti)

    def add_bytes(tf: tarfile.TarFile, rel_path: str, payload: bytes, mode: int = 0o600) -> None:
        ti = tarfile.TarInfo(name=rel_path)
        ti.type = tarfile.REGTYPE
        ti.size = len(payload)
        ti.mode = mode
        ti.uid = 0
        ti.gid = 0
        ti.uname = "root"
        ti.gname = "root"
        ti.mtime = now_ts
        tf.addfile(ti, io.BytesIO(payload))

    with tarfile.open(out_path, "w:gz", format=tarfile.USTAR_FORMAT) as tf:
        add_bytes(tf, "etc/config/lumen", uci_text.encode("utf-8"), mode=0o600)
        add_dir(tf, "etc/lumen", mode=0o700)
        add_dir(tf, "etc/lumen/certs", mode=0o700)
        for cid, (fullchain, privkey) in sorted(cert_files.items()):
            add_dir(tf, f"etc/lumen/certs/{cid}", mode=0o700)
            add_bytes(tf, f"etc/lumen/certs/{cid}/fullchain.pem", fullchain.encode("utf-8"), mode=0o600)
            add_bytes(tf, f"etc/lumen/certs/{cid}/privkey.pem", privkey.encode("utf-8"), mode=0o600)
        add_dir(tf, "etc/lumen/state", mode=0o700)
        state_bytes = (json.dumps(certs_state, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        add_bytes(tf, "etc/lumen/state/certs.json", state_bytes, mode=0o600)

    return out_path.stat().st_size


def derive_default_output_path(input_path: Path) -> Path:
    m = re.match(r"lucky_(.+?)_\d+\.\d+(?:\.\d+)?_(\d{8})\d*", input_path.stem, re.IGNORECASE)
    if m:
        host, ymd = m.group(1), m.group(2)
        return Path.cwd() / f"lumen-backup-{host}-{ymd}.tar.gz"
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M")
    return Path.cwd() / f"lumen-backup-{stamp}.tar.gz"


def redact_uci_preview(uci_text: str) -> str:
    return re.sub(
        r"(option\s+(?:api_id|api_secret|basic_auth)\s+)'[^']+'",
        r"\1'<REDACTED>'",
        uci_text,
    )


def print_migration_report(res: Dict[str, Any], out_path: Optional[Path], size_bytes: int) -> None:
    print("=== Lucky -> Lumen 无损迁移摘要 ===")
    print(f"  动态域名 (DDNS)   : {len(res['ddns_summary'])} 条")
    for d in res["ddns_summary"]:
        st = "启用" if d["enabled"] else "停用"
        print(f"    - [{st}] {d['name']} ({d['provider']} | {'+'.join(d['stacks'])}) -> {', '.join(d['domains'])}")

    print(f"  SSL 证书 (Certs)  : {len(res['cert_summary'])} 张")
    for c in res["cert_summary"]:
        pem_txt = f"已含完整证书链与私钥 (剩余 {c['days_left']} 天)" if c["has_pem"] else "仅配置 (导入后自动签发)"
        print(f"    - [{c['id']}] {c['name']} ({c['mode']}, {len(c['domains'])} 个域名, {pem_txt})")

    act_px = sum(1 for p in res["proxy_summary"] if p["enabled"])
    print(f"  反向代理 (Proxy)  : {len(res['proxy_summary'])} 条 (启用 {act_px} 条)")
    for p in res["proxy_summary"]:
        st = "启用" if p["enabled"] else "停用"
        print(f"    - [{st}] {p['name']}: {p['listen']} {', '.join(p['domains'])} -> {p['target']}")

    print(f"  端口转发 (PortFwd): {len(res['pf_summary'])} 条")
    for pf in res["pf_summary"]:
        st = "启用" if pf["enabled"] else "停用"
        print(f"    - [{st}] {pf['name']} ({pf['mode']}): {pf['proto']} :{pf['listen_port']} -> {pf['target']}")

    for n in res["notes"]:
        print(f"  [提示] {n}")
    for w in res["warnings"]:
        print(f"  [注意] {w}")

    if out_path is not None:
        print(f"\n[OK] 已生成 Lumen 备份包: {out_path} ({size_bytes} bytes)")
        print("恢复方式（任选其一）：")
        print("  1. LuCI 网页：服务 -> Lumen -> 服务与维护 -> 恢复备份 (.tar.gz) 上传该文件")
        print(f"  2. 命令行   ：/usr/libexec/lumen/lumen-ctl import-backup /tmp/{out_path.name}")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="将 Lucky 备份 (.zip / .lkcf / 解压目录 / .json) 无损转换为 Lumen 原生 .tar.gz 备份包",
    )
    parser.add_argument(
        "input",
        help="Lucky 备份路径（支持 WebUI 导出的 .zip 压缩包、单个 .lkcf/.conf 文件或解压后的配置目录）",
    )
    parser.add_argument(
        "-o", "--output",
        help="输出的 Lumen .tar.gz 备份路径（默认自动在当前目录生成 lumen-backup-*.tar.gz）",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="仅解析校验并输出脱敏迁移摘要，不写入归档文件",
    )
    parser.add_argument(
        "--print-uci",
        action="store_true",
        help="输出脱敏后的 /etc/config/lumen 配置预览",
    )
    parser.add_argument(
        "--keep-lucky-panel",
        action="store_true",
        help="保留指向原 Lucky 管理端口 (如 :16601) 的反向代理子规则为启用状态（默认自动停用）",
    )
    parser.add_argument(
        "--ddns-interval",
        type=int,
        default=None,
        help="覆盖 DDNS 定时检测间隔（1~59 分钟）",
    )
    parser.add_argument(
        "--renew-cycle",
        type=int,
        default=None,
        help="覆盖证书续签间隔天数（7~83 天，自动联动设置到期前续签天数 = 90 - 间隔）",
    )
    parser.add_argument(
        "--renew-days",
        type=int,
        default=None,
        help="覆盖证书到期前自动续签天数（7~83 天，自动联动设置续签间隔 = 90 - 天数）",
    )

    args = parser.parse_args(argv)
    in_path = Path(args.input).expanduser().resolve()
    if not in_path.exists():
        print(f"错误: 输入路径不存在: {in_path}", file=sys.stderr)
        return 1

    try:
        modules = load_lucky_modules(in_path)
        res = convert_lucky_to_lumen(
            modules,
            keep_lucky_panel=args.keep_lucky_panel,
            ddns_interval_override=args.ddns_interval,
            renew_days_override=args.renew_days,
            renew_cycle_override=args.renew_cycle,
        )
    except Exception as exc:
        print(f"转换失败: {exc}", file=sys.stderr)
        return 1

    if args.print_uci:
        print("=== /etc/config/lumen (脱敏预览) ===")
        print(redact_uci_preview(res["uci_text"]))

    if args.dry_run:
        print_migration_report(res, None, 0)
        return 0

    out_path = Path(args.output).expanduser().resolve() if args.output else derive_default_output_path(in_path)
    sz = write_lumen_backup_targz(out_path, res["uci_text"], res["cert_files"], res["certs_state"])
    print_migration_report(res, out_path, sz)
    return 0


if __name__ == "__main__":
    sys.exit(main())

//! Seek-based ip2region v2/v3 `.xdb` binary reader (IPv4 14B LE + IPv6 38B BE).
//!
//! Matches `root/usr/lib/lua/zora/geoip.lua` 1:1 without loading multi-megabyte
//! `.xdb` files into RAM.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const HEADER_LEN: usize = 256;
pub const VEC_ENTRY_SIZE: usize = 8;
pub const SEG_SIZE_V4: usize = 14;
pub const SEG_SIZE_V6: usize = 38;
pub const MAX_DATA_LEN: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IpFamily {
    V4,
    V6,
}

#[derive(Debug, Error)]
pub enum XdbError {
    #[error("empty xdb path")]
    EmptyPath,
    #[error("I/O error reading xdb: {0}")]
    Io(#[from] io::Error),
    #[error("file too small for 256-byte xdb header")]
    TooSmall,
    #[error("unsupported xdb version: {0}")]
    UnsupportedVersion(u16),
    #[error("unsupported xdb ip_version: {0}")]
    UnsupportedIpVersion(u16),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct XdbInfo {
    pub ok: bool,
    pub version: u16,
    pub ip_version: u16,
    pub family: IpFamily,
    pub created_at: u32,
    pub size: u64,
}

fn le_u16(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

fn le_u32(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

/// Validate the 256-byte ip2region v2/v3 `.xdb` header without loading the file.
pub fn inspect_xdb(path: &Path) -> Result<XdbInfo, XdbError> {
    if path.as_os_str().is_empty() {
        return Err(XdbError::EmptyPath);
    }

    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    if size <= HEADER_LEN as u64 {
        return Err(XdbError::TooSmall);
    }

    let mut hdr = [0u8; HEADER_LEN];
    file.read_exact(&mut hdr)?;

    let version = le_u16(&hdr, 0);
    if version != 2 && version != 3 {
        return Err(XdbError::UnsupportedVersion(version));
    }

    let ip_version = if version == 3 { le_u16(&hdr, 16) } else { 4 };
    if ip_version != 4 && ip_version != 6 {
        return Err(XdbError::UnsupportedIpVersion(ip_version));
    }

    let created_at = le_u32(&hdr, 4);
    let family = if ip_version == 6 {
        IpFamily::V6
    } else {
        IpFamily::V4
    };

    Ok(XdbInfo {
        ok: true,
        version,
        ip_version,
        family,
        created_at,
        size,
    })
}

/// Matches `is_private_v4` in `zora/geoip.lua`.
pub fn is_private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 0
        || a == 10
        || a == 127
        || a >= 224
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 100 && (64..=127).contains(&b))
}

/// Matches `is_private_v6_groups` in `zora/geoip.lua`.
pub fn is_private_v6(ip: Ipv6Addr) -> bool {
    let g = ip.segments();
    let z0_3 = g[0] == 0 && g[1] == 0 && g[2] == 0 && g[3] == 0;
    let z0_4 = z0_3 && g[4] == 0;
    let z0_5 = z0_4 && g[5] == 0;

    // Unspecified (::) and loopback (::1)
    if z0_5 && g[6] == 0 && (g[7] == 0 || g[7] == 1) {
        return true;
    }

    // Link-local (fe80::/10), ULA (fc00::/7), multicast (ff00::/8)
    if (0xfe80..=0xfebf).contains(&g[0])
        || (0xfc00..=0xfdff).contains(&g[0])
        || g[0] >= 0xff00
    {
        return true;
    }

    // IPv4-mapped / IPv4-compatible / IPv4-translated / NAT64 well-known prefix
    let is_v4_embed = (z0_4 && g[5] == 0xffff)
        || z0_5
        || (z0_3 && g[4] == 0xffff && g[5] == 0)
        || (g[0] == 0x0064 && g[1] == 0xff9b && g[2] == 0 && g[3] == 0 && g[4] == 0 && g[5] == 0);

    if is_v4_embed {
        let embedded = Ipv4Addr::new(
            (g[6] >> 8) as u8,
            (g[6] & 0xff) as u8,
            (g[7] >> 8) as u8,
            (g[7] & 0xff) as u8,
        );
        if is_private_v4(embedded) {
            return true;
        }
    }

    false
}

/// Parse an IPv4 or IPv6 string (stripping any `%zone` suffix on IPv6).
pub fn parse_ip_str(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains(':') {
        let without_zone = trimmed.split('%').next().unwrap_or("");
        without_zone.parse::<Ipv6Addr>().ok().map(IpAddr::V6)
    } else {
        trimmed.parse::<Ipv4Addr>().ok().map(IpAddr::V4)
    }
}

/// Seek-based binary search for an IPv4 address in a 14-byte LE segment `.xdb` file.
pub fn lookup_v4_file(file: &mut File, ip: Ipv4Addr) -> io::Result<Option<String>> {
    let [n1, n2, n3, n4] = ip.octets();
    let vec_off = HEADER_LEN as u64 + ((n1 as u64) * 256 + (n2 as u64)) * (VEC_ENTRY_SIZE as u64);
    file.seek(SeekFrom::Start(vec_off))?;

    let mut vbuf = [0u8; VEC_ENTRY_SIZE];
    if file.read_exact(&mut vbuf).is_err() {
        return Ok(None);
    }

    let s_ptr = le_u32(&vbuf, 0);
    let e_ptr = le_u32(&vbuf, 4);
    if s_ptr == 0 || e_ptr == 0 || e_ptr < s_ptr {
        return Ok(None);
    }

    let ip_u32 = u32::from_be_bytes([n1, n2, n3, n4]);
    let mut low: i64 = 0;
    let mut high: i64 = ((e_ptr - s_ptr) / (SEG_SIZE_V4 as u32)) as i64;
    let mut seg = [0u8; SEG_SIZE_V4];

    while low <= high {
        let mid = (low + high) / 2;
        let seg_off = (s_ptr as u64) + (mid as u64) * (SEG_SIZE_V4 as u64);
        file.seek(SeekFrom::Start(seg_off))?;
        if file.read_exact(&mut seg).is_err() {
            break;
        }
        let s_ip = le_u32(&seg, 0);
        let e_ip = le_u32(&seg, 4);
        if ip_u32 < s_ip {
            high = mid - 1;
        } else if ip_u32 > e_ip {
            low = mid + 1;
        } else {
            let d_len = le_u16(&seg, 8) as usize;
            let d_ptr = le_u32(&seg, 10) as u64;
            if d_len == 0 || d_len > MAX_DATA_LEN {
                return Ok(None);
            }
            file.seek(SeekFrom::Start(d_ptr))?;
            let mut data = vec![0u8; d_len];
            if file.read_exact(&mut data).is_err() {
                return Ok(None);
            }
            return Ok(Some(String::from_utf8_lossy(&data).into_owned()));
        }
    }

    Ok(None)
}

/// Seek-based binary search for an IPv6 address in a 38-byte BE segment `.xdb` file.
pub fn lookup_v6_file(file: &mut File, ip: Ipv6Addr) -> io::Result<Option<String>> {
    let ipb = ip.octets();
    let vec_off =
        HEADER_LEN as u64 + ((ipb[0] as u64) * 256 + (ipb[1] as u64)) * (VEC_ENTRY_SIZE as u64);
    file.seek(SeekFrom::Start(vec_off))?;

    let mut vbuf = [0u8; VEC_ENTRY_SIZE];
    if file.read_exact(&mut vbuf).is_err() {
        return Ok(None);
    }

    let s_ptr = le_u32(&vbuf, 0);
    let e_ptr = le_u32(&vbuf, 4);
    if s_ptr == 0 || e_ptr == 0 || e_ptr < s_ptr {
        return Ok(None);
    }

    let mut low: i64 = 0;
    let mut high: i64 = ((e_ptr - s_ptr) / (SEG_SIZE_V6 as u32)) as i64;
    let mut seg = [0u8; SEG_SIZE_V6];

    while low <= high {
        let mid = (low + high) / 2;
        let seg_off = (s_ptr as u64) + (mid as u64) * (SEG_SIZE_V6 as u64);
        file.seek(SeekFrom::Start(seg_off))?;
        if file.read_exact(&mut seg).is_err() {
            break;
        }
        let s_ip = &seg[0..16];
        let e_ip = &seg[16..32];
        if &ipb[..] < s_ip {
            high = mid - 1;
        } else if &ipb[..] > e_ip {
            low = mid + 1;
        } else {
            let d_len = le_u16(&seg, 32) as usize;
            let d_ptr = le_u32(&seg, 34) as u64;
            if d_len == 0 || d_len > MAX_DATA_LEN {
                return Ok(None);
            }
            file.seek(SeekFrom::Start(d_ptr))?;
            let mut data = vec![0u8; d_len];
            if file.read_exact(&mut data).is_err() {
                return Ok(None);
            }
            return Ok(Some(String::from_utf8_lossy(&data).into_owned()));
        }
    }

    Ok(None)
}

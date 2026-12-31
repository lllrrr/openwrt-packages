//! Minimal zero-dependency POSIX `ustar` tar.gz writer & hardened reader over `flate2`.
//!
//! Enforces strict extraction safety:
//! - Rejects absolute paths, `..` traversal, NUL bytes, backslashes, symlinks, hardlinks,
//!   and special device/FIFO entries.
//! - Enforces per-entry and total decompressed byte caps against zip/tar bombs.

use std::collections::BTreeSet;
use std::io::{Read, Write};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;

const BLOCK_SIZE: usize = 512;
pub(crate) const MAX_ARCHIVE_ENTRY_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const MAX_ARCHIVE_TOTAL_BYTES: usize = 128 * 1024 * 1024;
pub(crate) const MAX_ARCHIVE_ENTRIES: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TarEntry {
    pub path: String,
    pub mode: u32,
    pub mtime: u64,
    pub data: Vec<u8>,
}

/// Validate a relative tar archive member path (no leading `/`, no `..`, no NUL/backslash).
pub(crate) fn validate_tar_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim_start_matches("./");
    if trimmed.is_empty() || trimmed.len() > 255 {
        return Err(format!("invalid archive path length: '{raw}'"));
    }
    if trimmed.starts_with('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err(format!("unsafe archive path: '{raw}'"));
    }
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!("unsafe archive path segment in '{raw}'"));
        }
    }
    Ok(trimmed.to_string())
}

/// Stream a slice of regular-file entries into a gzip-compressed POSIX `ustar` archive.
pub(crate) fn write_tar_gz<W: Write>(writer: W, entries: &[TarEntry]) -> Result<(), String> {
    let mut gz = GzEncoder::new(writer, Compression::default());
    for entry in entries {
        let rel = validate_tar_path(&entry.path)?;
        write_ustar_header(&mut gz, &rel, entry.mode & 0o777, entry.data.len() as u64, entry.mtime)?;
        gz.write_all(&entry.data)
            .map_err(|e| format!("tar write data failed: {e}"))?;
        let rem = entry.data.len() % BLOCK_SIZE;
        if rem != 0 {
            let pad = [0u8; BLOCK_SIZE];
            gz.write_all(&pad[..BLOCK_SIZE - rem])
                .map_err(|e| format!("tar write pad failed: {e}"))?;
        }
    }
    // Two 512-byte zero blocks mark end-of-archive.
    gz.write_all(&[0u8; BLOCK_SIZE * 2])
        .map_err(|e| format!("tar write eof blocks failed: {e}"))?;
    gz.finish()
        .map_err(|e| format!("gzip finish failed: {e}"))?;
    Ok(())
}

/// Read all regular files from a gzip-compressed POSIX `ustar` archive, enforcing
/// strict path hygiene, unique paths, and byte/entry caps.
pub(crate) fn read_tar_gz<R: Read>(reader: R) -> Result<Vec<TarEntry>, String> {
    read_tar_gz_with_limits(
        reader,
        MAX_ARCHIVE_ENTRIES,
        MAX_ARCHIVE_ENTRY_BYTES,
        MAX_ARCHIVE_TOTAL_BYTES,
    )
}

pub(crate) fn read_tar_gz_with_limits<R: Read>(
    reader: R,
    max_entries: usize,
    max_entry_bytes: usize,
    max_total_bytes: usize,
) -> Result<Vec<TarEntry>, String> {
    let mut gz = GzDecoder::new(reader);
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    let mut total_bytes = 0usize;
    let mut header = [0u8; BLOCK_SIZE];
    let mut pending_long_path: Option<String> = None;

    loop {
        if !read_exact_or_eof(&mut gz, &mut header)? {
            break;
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }
        verify_ustar_checksum(&header)?;

        let name_raw = read_cstr(&header[0..100]);
        let prefix_raw = read_cstr(&header[345..500]);
        let header_path = if prefix_raw.is_empty() {
            name_raw
        } else {
            format!("{prefix_raw}/{name_raw}")
        };
        let typeflag = header[156];
        let size = parse_octal(&header[124..136])? as usize;
        let mode = (parse_octal(&header[100..108])? as u32) & 0o777;
        let mtime = parse_octal(&header[136..148])?;

        // GNU LongLink ('L') and PAX extended headers ('x'/'g') carry >100-byte paths
        // for the immediately following entry.
        if matches!(typeflag, b'L' | b'x' | b'g') {
            const MAX_EXT_HDR_BYTES: usize = 4096;
            if size > MAX_EXT_HDR_BYTES {
                return Err(format!(
                    "tar extended header exceeds {MAX_EXT_HDR_BYTES}B cap"
                ));
            }
            let mut ext_data = vec![0u8; size];
            gz.read_exact(&mut ext_data)
                .map_err(|e| format!("truncated tar extended header: {e}"))?;
            let rem = size % BLOCK_SIZE;
            if rem != 0 {
                let mut pad = [0u8; BLOCK_SIZE];
                gz.read_exact(&mut pad[..BLOCK_SIZE - rem])
                    .map_err(|e| format!("truncated tar extended header padding: {e}"))?;
            }
            if typeflag == b'L' {
                let nul_end = ext_data
                    .iter()
                    .position(|&b| b == 0)
                    .unwrap_or(ext_data.len());
                let p = String::from_utf8_lossy(&ext_data[..nul_end]).into_owned();
                if !p.is_empty() {
                    pending_long_path = Some(p);
                }
            } else if typeflag == b'x' {
                if let Some(p) = parse_pax_path(&ext_data) {
                    pending_long_path = Some(p);
                }
            }
            continue;
        }

        let full_raw = pending_long_path.take().unwrap_or(header_path);

        // Directories (typeflag '5') have zero payload; skip them safely after validating.
        if typeflag == b'5' {
            let trimmed = full_raw.trim_end_matches('/');
            if !trimmed.is_empty() && trimmed != "." {
                let _ = validate_tar_path(trimmed)?;
            }
            continue;
        }
        // Only regular files ('0' or '\0') are permitted; reject symlinks/hardlinks/devices.
        if typeflag != b'0' && typeflag != 0 {
            return Err(format!(
                "unsupported tar entry type '{}' for '{}'",
                typeflag as char, full_raw
            ));
        }
        let rel = validate_tar_path(&full_raw)?;
        if !seen.insert(rel.clone()) {
            return Err(format!("duplicate archive entry: '{rel}'"));
        }
        if out.len() >= max_entries {
            return Err(format!("archive exceeds max entry cap ({max_entries})"));
        }
        if size > max_entry_bytes {
            return Err(format!(
                "archive entry '{rel}' ({size}B) exceeds per-entry cap ({max_entry_bytes}B)"
            ));
        }
        total_bytes = total_bytes
            .checked_add(size)
            .ok_or_else(|| "archive total size overflow".to_string())?;
        if total_bytes > max_total_bytes {
            return Err(format!(
                "archive exceeds total uncompressed cap ({max_total_bytes}B)"
            ));
        }

        let mut data = vec![0u8; size];
        gz.read_exact(&mut data)
            .map_err(|e| format!("truncated tar payload for '{rel}': {e}"))?;
        let rem = size % BLOCK_SIZE;
        if rem != 0 {
            let mut pad = [0u8; BLOCK_SIZE];
            gz.read_exact(&mut pad[..BLOCK_SIZE - rem])
                .map_err(|e| format!("truncated tar padding for '{rel}': {e}"))?;
        }
        out.push(TarEntry {
            path: rel,
            mode,
            mtime,
            data,
        });
    }
    Ok(out)
}

fn write_ustar_header<W: Write>(
    w: &mut W,
    path: &str,
    mode: u32,
    size: u64,
    mtime: u64,
) -> Result<(), String> {
    let mut hdr = [0u8; BLOCK_SIZE];
    let (prefix, name) = split_ustar_path(path)?;
    hdr[0..name.len()].copy_from_slice(name.as_bytes());
    write_octal(&mut hdr[100..108], u64::from(mode), 7);
    write_octal(&mut hdr[108..116], 0, 7); // uid
    write_octal(&mut hdr[116..124], 0, 7); // gid
    write_octal(&mut hdr[124..136], size, 11);
    write_octal(&mut hdr[136..148], mtime, 11);
    hdr[148..156].fill(b' '); // checksum placeholder
    hdr[156] = b'0'; // regular file
    hdr[257..263].copy_from_slice(b"ustar\0");
    hdr[263..265].copy_from_slice(b"00");
    hdr[265..269].copy_from_slice(b"root");
    hdr[297..301].copy_from_slice(b"root");
    if !prefix.is_empty() {
        hdr[345..345 + prefix.len()].copy_from_slice(prefix.as_bytes());
    }
    let cksum: u64 = hdr.iter().map(|&b| u64::from(b)).sum();
    let s = format!("{cksum:06o}\0 ");
    hdr[148..156].copy_from_slice(s.as_bytes());
    w.write_all(&hdr)
        .map_err(|e| format!("tar write header failed: {e}"))
}

fn split_ustar_path(path: &str) -> Result<(&str, &str), String> {
    if path.len() <= 100 {
        return Ok(("", path));
    }
    for (idx, ch) in path.char_indices() {
        if ch == '/' {
            let prefix = &path[..idx];
            let name = &path[idx + 1..];
            if prefix.len() <= 155 && !name.is_empty() && name.len() <= 100 {
                return Ok((prefix, name));
            }
        }
    }
    Err(format!("path too long for POSIX ustar header: '{path}'"))
}

fn write_octal(slot: &mut [u8], val: u64, digits: usize) {
    let s = format!("{val:0width$o}", width = digits);
    let bytes = s.as_bytes();
    let n = bytes.len().min(slot.len().saturating_sub(1));
    slot[..n].copy_from_slice(&bytes[bytes.len() - n..]);
    if n < slot.len() {
        slot[n] = 0;
    }
}

fn parse_octal(slot: &[u8]) -> Result<u64, String> {
    let s = std::str::from_utf8(slot)
        .map_err(|_| "non-UTF8 tar header octal field".to_string())?
        .trim_matches(|c: char| c == '\0' || c == ' ');
    if s.is_empty() {
        return Ok(0);
    }
    u64::from_str_radix(s, 8).map_err(|e| format!("invalid tar octal field '{s}': {e}"))
}

fn parse_pax_path(data: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(data).ok()?;
    let mut rest = text;
    while !rest.is_empty() {
        let sp = rest.find(' ')?;
        let len: usize = rest[..sp].parse().ok()?;
        if len == 0 || len > rest.len() {
            break;
        }
        let rec = &rest[sp + 1..len];
        let rec = rec.strip_suffix('\n').unwrap_or(rec);
        if let Some(val) = rec.strip_prefix("path=") {
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
        rest = &rest[len..];
    }
    None
}

fn read_cstr(slot: &[u8]) -> String {
    let end = slot.iter().position(|&b| b == 0).unwrap_or(slot.len());
    String::from_utf8_lossy(&slot[..end]).into_owned()
}

fn verify_ustar_checksum(hdr: &[u8; BLOCK_SIZE]) -> Result<(), String> {
    let expected = parse_octal(&hdr[148..156])?;
    let mut sum: u64 = 0;
    for (i, &b) in hdr.iter().enumerate() {
        if (148..156).contains(&i) {
            sum += u64::from(b' ');
        } else {
            sum += u64::from(b);
        }
    }
    if sum != expected {
        return Err(format!(
            "tar header checksum mismatch (expected {expected:#o}, got {sum:#o})"
        ));
    }
    Ok(())
}

fn read_exact_or_eof<R: Read>(r: &mut R, buf: &mut [u8]) -> Result<bool, String> {
    let mut filled = 0usize;
    while filled < buf.len() {
        match r.read(&mut buf[filled..]) {
            Ok(0) => {
                if filled == 0 {
                    return Ok(false);
                }
                return Err("unexpected EOF mid-tar-header".to_string());
            }
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("tar read error: {e}")),
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ustar_roundtrip_and_long_path_prefix() {
        let long_path = format!("a/b/c/{}/payload.json", "sub".repeat(35));
        let entries = [
            TarEntry {
                path: "manifest.json".to_string(),
                mode: 0o644,
                mtime: 1_767_000_000,
                data: br#"{"schema_version":1}"#.to_vec(),
            },
            TarEntry {
                path: long_path.clone(),
                mode: 0o600,
                mtime: 1_767_000_001,
                data: vec![0x5a; 1029],
            },
        ];
        let mut buf = Vec::new();
        write_tar_gz(&mut buf, &entries).unwrap();
        let decoded = read_tar_gz(&buf[..]).unwrap();
        assert_eq!(decoded, entries);
    }

    #[test]
    fn test_ustar_rejects_traversal_and_oversize_bomb() {
        assert!(validate_tar_path("../etc/passwd").is_err());
        assert!(validate_tar_path("/etc/passwd").is_err());
        assert!(validate_tar_path("a\\b").is_err());
        assert!(validate_tar_path("a/../b").is_err());

        let entries = [TarEntry {
            path: "big.bin".to_string(),
            mode: 0o644,
            mtime: 1,
            data: vec![0u8; 2048],
        }];
        let mut buf = Vec::new();
        write_tar_gz(&mut buf, &entries).unwrap();
        let err = read_tar_gz_with_limits(&buf[..], 10, 1024, 4096).unwrap_err();
        assert!(err.contains("exceeds per-entry cap"), "{err}");
    }

    #[test]
    fn test_ustar_supports_gnu_longlink_and_pax_path() {
        let long_path = format!(
            "zora-4.5.2-rc1/luci-theme-zora/htdocs/luci-static/resources/zora/overview/{}.js",
            "long_name_".repeat(5)
        );
        assert!(long_path.len() > 100);
        let mut raw_tar = Vec::new();
        let long_bytes = format!("{long_path}\0").into_bytes();
        let mut lhdr = [0u8; BLOCK_SIZE];
        lhdr[..13].copy_from_slice(b"././@LongLink");
        write_octal(&mut lhdr[100..108], 0o644, 7);
        write_octal(&mut lhdr[124..136], long_bytes.len() as u64, 11);
        lhdr[148..156].fill(b' ');
        lhdr[156] = b'L';
        lhdr[257..263].copy_from_slice(b"ustar ");
        let lsum: u32 = lhdr.iter().map(|&b| u32::from(b)).sum();
        write_octal(&mut lhdr[148..155], u64::from(lsum), 6);
        lhdr[155] = b' ';
        raw_tar.extend_from_slice(&lhdr);
        raw_tar.extend_from_slice(&long_bytes);
        let lrem = long_bytes.len() % BLOCK_SIZE;
        if lrem != 0 {
            raw_tar.extend_from_slice(&vec![0u8; BLOCK_SIZE - lrem]);
        }
        write_ustar_header(&mut raw_tar, "truncated_placeholder.js", 0o644, 5, 1).unwrap();
        raw_tar.extend_from_slice(b"hello");
        raw_tar.extend_from_slice(&[0u8; BLOCK_SIZE - 5]);
        raw_tar.extend_from_slice(&[0u8; BLOCK_SIZE * 2]);

        let mut gz_buf = Vec::new();
        {
            let mut enc = GzEncoder::new(&mut gz_buf, Compression::default());
            enc.write_all(&raw_tar).unwrap();
            enc.finish().unwrap();
        }
        let decoded = read_tar_gz(&gz_buf[..]).unwrap();
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0].path, long_path);
        assert_eq!(decoded[0].data, b"hello");

        let pax = b"28 path=a/b/pax_long_file.js\n";
        assert_eq!(parse_pax_path(pax).as_deref(), Some("a/b/pax_long_file.js"));
    }
}

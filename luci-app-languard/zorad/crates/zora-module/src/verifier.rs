//! SHA-256 helpers and a pluggable manifest `Verifier` trait with a real
//! Ed25519 implementation backed by `ed25519-dalek` (no fake crypto).

use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};

use crate::error::ModuleError;
use crate::manifest::ModuleManifest;

pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    hex_encode(&digest)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn hex_decode(raw: &str) -> Result<Vec<u8>, ModuleError> {
    if raw.len() & 1 != 0 {
        return Err(ModuleError::esignature(
            "hex input must have an even number of characters",
        ));
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i < bytes.len() {
        let hi = hex_nibble(bytes[i])
            .ok_or_else(|| ModuleError::esignature("invalid hex character"))?;
        let lo = hex_nibble(bytes[i + 1])
            .ok_or_else(|| ModuleError::esignature("invalid hex character"))?;
        out.push((hi << 4) | lo);
        i += 2;
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Pluggable manifest signature verifier.
pub trait Verifier: Send + Sync {
    fn verify(&self, manifest: &ModuleManifest) -> Result<(), ModuleError>;
}

/// Real Ed25519 verifier over `ModuleManifest::signing_bytes()`.
/// Signatures are lowercase/uppercase hex encoded 64-byte Ed25519 signatures.
#[derive(Debug, Clone)]
pub struct Ed25519Verifier {
    public_key: VerifyingKey,
}

impl Ed25519Verifier {
    pub fn new(public_key: [u8; 32]) -> Result<Self, ModuleError> {
        let public_key = VerifyingKey::from_bytes(&public_key)
            .map_err(|e| ModuleError::esignature(format!("invalid Ed25519 public key: {e}")))?;
        Ok(Self { public_key })
    }

    pub fn from_hex(public_key_hex: &str) -> Result<Self, ModuleError> {
        let bytes = hex_decode(public_key_hex)?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| ModuleError::esignature("Ed25519 public key must be 32 bytes"))?;
        Self::new(arr)
    }

    pub fn verify_raw(&self, message: &[u8], sig_bytes: &[u8]) -> Result<(), ModuleError> {
        let sig_arr: [u8; 64] = sig_bytes
            .try_into()
            .map_err(|_| ModuleError::esignature("Ed25519 signature must be 64 bytes"))?;
        let signature = Signature::from_bytes(&sig_arr);
        self.public_key
            .verify_strict(message, &signature)
            .map_err(|e| ModuleError::esignature(format!("Ed25519 verification failed: {e}")))
    }
}

impl Verifier for Ed25519Verifier {
    fn verify(&self, manifest: &ModuleManifest) -> Result<(), ModuleError> {
        let Some(sig_hex) = manifest.signature.as_deref() else {
            return Err(ModuleError::esignature("manifest is unsigned"));
        };
        let sig_bytes = hex_decode(sig_hex)?;
        let message = manifest.signing_bytes();
        self.verify_raw(message.as_slice(), &sig_bytes)
    }
}

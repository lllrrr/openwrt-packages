//! Typed error codes shared by the SDK and matching the fixed Zora broker contract.

use std::fmt;

use serde::{Serialize, Serializer};

/// Stable machine-readable error codes. `EACCES` is returned by the broker ACL
/// whenever `module_read` attempts a declared `write_action`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorCode {
    Eacces,
    Einval,
    Enoent,
    Eexist,
    Enotdir,
    Eio,
    Enosys,
    Etimedout,
    Econnrefused,
    Eperm,
    Esignature,
    Ecrashed,
}

impl ErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Eacces => "EACCES",
            Self::Einval => "EINVAL",
            Self::Enoent => "ENOENT",
            Self::Eexist => "EEXIST",
            Self::Enotdir => "ENOTDIR",
            Self::Eio => "EIO",
            Self::Enosys => "ENOSYS",
            Self::Etimedout => "ETIMEDOUT",
            Self::Econnrefused => "ECONNREFUSED",
            Self::Eperm => "EPERM",
            Self::Esignature => "ESIGNATURE",
            Self::Ecrashed => "ECRASHED",
        }
    }
}

impl Serialize for ErrorCode {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleError {
    pub code: ErrorCode,
    pub message: String,
}

impl ModuleError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn eacces(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Eacces, message)
    }

    pub fn einval(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Einval, message)
    }

    pub fn enoent(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Enoent, message)
    }

    pub fn eio(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Eio, message)
    }

    pub fn enosys(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Enosys, message)
    }

    pub fn esignature(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Esignature, message)
    }

    pub fn from_io(context: &str, err: std::io::Error) -> Self {
        let code = match err.kind() {
            std::io::ErrorKind::NotFound => ErrorCode::Enoent,
            std::io::ErrorKind::PermissionDenied => ErrorCode::Eacces,
            std::io::ErrorKind::InvalidInput => ErrorCode::Einval,
            std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => {
                ErrorCode::Etimedout
            }
            std::io::ErrorKind::ConnectionRefused => ErrorCode::Econnrefused,
            _ => ErrorCode::Eio,
        };
        Self::new(code, format!("{context}: {err}"))
    }
}

impl fmt::Display for ModuleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for ModuleError {}

impl Serialize for ModuleError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("ModuleError", 2)?;
        s.serialize_field("code", &self.code)?;
        s.serialize_field("message", &self.message)?;
        s.end()
    }
}

impl From<std::io::Error> for ModuleError {
    fn from(err: std::io::Error) -> Self {
        Self::from_io("io", err)
    }
}

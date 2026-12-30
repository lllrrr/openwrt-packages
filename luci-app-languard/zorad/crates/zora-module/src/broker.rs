//! Fixed broker authorization helpers and route constants.
//!
//! The broker exposes five fixed ubus methods (`module_list`, `module_status`,
//! `module_read`, `module_write`, `module_manage`) and the HTTP bridge
//! `/api/v1/modules/{id}/{action}` (planned host integration). Module authors
//! never add new host RPCs: they declare actions in their manifest and the broker
//! enforces the ACL.
//!
//! Contract distinction:
//! - `authorize_read`: `module_read`/L2 `WireRequest::Read`; only `read_actions`.
//! - `authorize_write`: strict write channel (`WireRequest::Write`); only `write_actions`.
//! - `authorize(manifest, BrokerAccess::ModuleWrite, action)` / `authorize_admin`:
//!   administrative `module_write` broker, allows declared read or write actions.

use crate::error::ModuleError;
use crate::manifest::{is_safe_action, is_valid_module_id, ModuleManifest};

/// The five fixed ubus broker methods implemented by the host (never by modules).
pub const BROKER_UBUS_METHODS: [&str; 5] = [
    "module_list",
    "module_status",
    "module_read",
    "module_write",
    "module_manage",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrokerAccess {
    /// `module_read`: read-only; may NEVER invoke a declared write action.
    ModuleRead,
    /// `module_write`: admin write broker; may invoke declared read or write actions.
    ModuleWrite,
}

/// Authorize a module action call. Returns typed `EACCES` for undeclared actions
/// and guaranteed `EACCES` when `module_read` targets a declared `write_action`.
pub fn authorize(
    manifest: &ModuleManifest,
    access: BrokerAccess,
    action: &str,
) -> Result<(), ModuleError> {
    if !is_safe_action(action) {
        return Err(ModuleError::einval(format!("invalid action token '{action}'")));
    }
    let in_read = manifest.read_actions.iter().any(|a| a == action);
    let in_write = manifest.write_actions.iter().any(|a| a == action);
    match access {
        BrokerAccess::ModuleRead => {
            if in_write {
                return Err(ModuleError::eacces(format!(
                    "module_read cannot invoke write action '{action}'"
                )));
            }
            if in_read {
                Ok(())
            } else {
                Err(ModuleError::eacces(format!(
                    "action '{action}' is not declared in read_actions"
                )))
            }
        }
        BrokerAccess::ModuleWrite => {
            if in_read || in_write {
                Ok(())
            } else {
                Err(ModuleError::eacces(format!(
                    "action '{action}' is not declared by module '{}'",
                    manifest.id
                )))
            }
        }
    }
}

pub fn authorize_read(manifest: &ModuleManifest, action: &str) -> Result<(), ModuleError> {
    authorize(manifest, BrokerAccess::ModuleRead, action)
}

/// Strict write-channel authorization used by L2 `WireRequest::Write`.
/// Only declared `write_actions` are allowed; read actions are rejected with
/// `EACCES` on the write channel (use `module_read` / `authorize_read`).
pub fn authorize_write(manifest: &ModuleManifest, action: &str) -> Result<(), ModuleError> {
    if !is_safe_action(action) {
        return Err(ModuleError::einval(format!("invalid action token '{action}'")));
    }
    if manifest.write_actions.iter().any(|a| a == action) {
        Ok(())
    } else if manifest.read_actions.iter().any(|a| a == action) {
        Err(ModuleError::eacces(format!(
            "write channel cannot invoke read action '{action}'"
        )))
    } else {
        Err(ModuleError::eacces(format!(
            "action '{action}' is not declared in write_actions"
        )))
    }
}

/// Administrative `module_write` broker authorization (allows declared read or
/// write actions) for host admin RPCs/HTTP management paths.
pub fn authorize_admin(manifest: &ModuleManifest, action: &str) -> Result<(), ModuleError> {
    authorize(manifest, BrokerAccess::ModuleWrite, action)
}

/// Build the fixed HTTP bridge path `/api/v1/modules/{id}/{action}` after validating
/// both segments against path traversal / unsafe characters.
pub fn http_module_action_path(id: &str, action: &str) -> Result<String, ModuleError> {
    if !is_valid_module_id(id) {
        return Err(ModuleError::einval(format!("invalid module id '{id}'")));
    }
    if !is_safe_action(action) {
        return Err(ModuleError::einval(format!("invalid action '{action}'")));
    }
    Ok(format!("/api/v1/modules/{id}/{action}"))
}

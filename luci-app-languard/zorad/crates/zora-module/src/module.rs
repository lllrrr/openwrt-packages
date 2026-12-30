//! L1 in-process module lifecycle trait and execution context.

use std::path::PathBuf;

use serde_json::Value;

use crate::error::ModuleError;
use crate::manifest::ModuleManifest;

/// Runtime context supplied by the daemon to an L1 module.
#[derive(Debug, Clone)]
pub struct ModuleContext {
    /// Confined module data root. All manifest `allowed_paths` are relative to it.
    pub data_dir: PathBuf,
    pub module_id: String,
}

impl ModuleContext {
    pub fn new(data_dir: impl Into<PathBuf>, module_id: impl Into<String>) -> Self {
        Self {
            data_dir: data_dir.into(),
            module_id: module_id.into(),
        }
    }
}

/// L1 in-process module contract. L2 modules implement the same logical
/// lifecycle over the UDS wire protocol in [`crate::uds`].
pub trait ZoraModule: Send {
    fn id(&self) -> &str;
    fn manifest(&self) -> &ModuleManifest;

    fn start(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    fn tick(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }

    fn read(
        &mut self,
        action: &str,
        _params: &Value,
        _ctx: &ModuleContext,
    ) -> Result<Value, ModuleError> {
        Err(ModuleError::new(
            crate::error::ErrorCode::Enoent,
            format!("unknown read action '{action}'"),
        ))
    }

    fn write(
        &mut self,
        action: &str,
        _params: &Value,
        _ctx: &ModuleContext,
    ) -> Result<Value, ModuleError> {
        Err(ModuleError::new(
            crate::error::ErrorCode::Eacces,
            format!("write action not implemented: '{action}'"),
        ))
    }

    fn stop(&mut self, _ctx: &ModuleContext) -> Result<(), ModuleError> {
        Ok(())
    }
}

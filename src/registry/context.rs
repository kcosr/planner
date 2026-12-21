//! Arguments, responses and permissions for planning operations.
use crate::model::{Error, Result};
use chrono::{DateTime, Utc};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::collections::BTreeSet;
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct Context {
    pub now: DateTime<Utc>,
    pub seq: i64,
    pub epoch: Uuid,
    /// None denotes the owner. Agents always have an explicit set.
    pub grants: Option<BTreeSet<String>>,
}
impl Context {
    pub fn can(&self, name: &str) -> bool {
        self.can_all(&[name])
    }
    /// A partial grant cannot expose an optional result. Only depend on the
    /// entire set when the caller can actually receive that result.
    pub fn can_all(&self, names: &[&str]) -> bool {
        let Some(grants) = &self.grants else {
            return true;
        };
        if !names.iter().all(|name| grants.contains(*name)) {
            return false;
        }
        super::record_grants(names);
        true
    }
    pub fn require(&self, name: &str) -> Result<()> {
        if self.can(name) {
            Ok(())
        } else {
            Err(Error::new(
                "forbidden",
                format!("Grant {name} to this agent to use this operation"),
            ))
        }
    }
}
pub fn input<I: DeserializeOwned>(args: Value) -> Result<I> {
    serde_json::from_value(args).map_err(|e| Error::invalid(e.to_string()))
}
pub fn output<O: Serialize>(value: &O) -> Result<Value> {
    serde_json::to_value(value)
        .map_err(|_| Error::new("contract_error", "Unable to serialize result"))
}

pub fn forbidden() -> Error {
    Error::new(
        "forbidden",
        "This operation is not available to this client",
    )
}

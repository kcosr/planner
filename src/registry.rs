//! The single operation catalog for HTTP, MCP and the CLI.
use crate::model::{Error, Result};
use chrono::{DateTime, Utc};
use schemars::{JsonSchema, schema_for};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::OnceLock;
use uuid::Uuid;

pub const CATALOG_VERSION: u32 = 3;

#[derive(Clone, Debug)]
pub struct Context {
    pub now: DateTime<Utc>,
    pub seq: i64,
    pub epoch: Uuid,
    /// None denotes the owner. Agents always have an explicit set.
    pub grants: Option<BTreeSet<String>>,
}
// Only grants actually exercised by a successful command (including
// optional disclosures) must still hold when its receipt is replayed.
tokio::task_local! {static USED:std::cell::RefCell<BTreeSet<String>>;}
pub fn with_grants<T>(run: impl FnOnce() -> Result<T>) -> Result<(T, BTreeSet<String>)> {
    USED.sync_scope(Default::default(), || {
        let output = run()?;
        Ok((output, USED.with(|set| set.take())))
    })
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
        let _ = USED.try_with(|set| {
            set.borrow_mut()
                .extend(names.iter().copied().map(String::from))
        });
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
#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Failure {
    error: Error,
}
#[derive(Serialize)]
pub struct Tool {
    pub name: &'static str,
    pub description: &'static str,
    pub kind: &'static str,
    pub input_schema: Value,
    pub output_schema: Value,
    #[serde(skip)]
    inputs: OnceLock<jsonschema::Validator>,
    #[serde(skip)]
    outputs: OnceLock<jsonschema::Validator>,
}
fn schema<T: JsonSchema>() -> Value {
    // JSON Schema has no unsigned-integer format. Use bounds that ordinary
    // clients (including the MCP SDK) can enforce without custom formats.
    fn normalize(node: &mut Value) {
        match node {
            Value::Object(object) => {
                let max = match object.get("format").and_then(Value::as_str) {
                    Some("uint8") => Some(u8::MAX as u64),
                    Some("uint16") => Some(u16::MAX as u64),
                    Some("uint32") => Some(u32::MAX as u64),
                    Some("uint64" | "uint") => Some(u64::MAX),
                    _ => None,
                };
                if let Some(maximum) = max {
                    object.remove("format");
                    object.entry("minimum").or_insert(json!(0));
                    object.entry("maximum").or_insert(json!(maximum));
                }
                object.values_mut().for_each(normalize);
            }
            Value::Array(items) => items.iter_mut().for_each(normalize),
            _ => {}
        }
    }
    let mut schema = serde_json::to_value(schema_for!(T)).expect("static schema");
    normalize(&mut schema);
    schema
}
impl Tool {
    pub fn read<I: JsonSchema, O: JsonSchema>(
        name: &'static str,
        description: &'static str,
    ) -> Self {
        Self::new::<I, O>(name, description, "read")
    }
    pub fn write<I: JsonSchema, O: JsonSchema>(
        name: &'static str,
        description: &'static str,
    ) -> Self {
        Self::new::<I, O>(name, description, "write")
    }
    pub fn delete<I: JsonSchema, O: JsonSchema>(
        name: &'static str,
        description: &'static str,
    ) -> Self {
        Self::new::<I, O>(name, description, "delete")
    }
    fn new<I: JsonSchema, O: JsonSchema>(
        name: &'static str,
        description: &'static str,
        kind: &'static str,
    ) -> Self {
        let mut input_schema = schema::<I>();
        if kind != "read" {
            input_schema["properties"]["operation_id"] = json!({"type":"string","format":"uuid","description":"A new UUID for this change. Reuse the same ID and input to safely retry."});
            if input_schema.get("required").is_none() {
                input_schema["required"] = json!([]);
            }
            input_schema["required"]
                .as_array_mut()
                .unwrap()
                .push(json!("operation_id"));
        }
        let mut success = schema::<O>();
        let mut failure = schema::<Failure>();
        let mut defs = serde_json::Map::new();
        for node in [&mut success, &mut failure] {
            let obj = node.as_object_mut().unwrap();
            obj.remove("$schema");
            if let Some(Value::Object(m)) = obj.remove("$defs") {
                defs.extend(m);
            }
        }
        let output_schema = json!({"type":"object","anyOf":[success,failure],"$defs":defs});
        Self {
            name,
            description,
            kind,
            input_schema,
            output_schema,
            inputs: OnceLock::new(),
            outputs: OnceLock::new(),
        }
    }
    pub fn validate_input(&self, v: &Value) -> Result<()> {
        self.inputs
            .get_or_init(|| {
                jsonschema::validator_for(&self.input_schema).expect("valid input schema")
            })
            .validate(v)
            .map_err(|error| {
                Error::invalid(format!("{} at {}", error.masked(), error.instance_path()))
            })
    }
    pub fn validate_output(&self, v: &Value) -> Result<()> {
        self.outputs
            .get_or_init(|| {
                jsonschema::validator_for(&self.output_schema).expect("valid output schema")
            })
            .validate(v)
            .map_err(|_| {
                Error::new(
                    "contract_error",
                    format!("{} produced an invalid result", self.name),
                )
            })
    }
}
pub fn tools() -> &'static [Tool] {
    static TOOLS: OnceLock<Vec<Tool>> = OnceLock::new();
    TOOLS.get_or_init(|| {
        let mut all = crate::queries::tools();
        all.extend(crate::commands::tools());
        all
    })
}
pub fn tool(name: &str) -> Result<&'static Tool> {
    tools()
        .iter()
        .find(|t| t.name == name)
        .ok_or_else(|| Error::new("not_found", "Unknown operation"))
}

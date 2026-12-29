//! The single operation catalog for HTTP, MCP and the CLI.
use crate::model::{Error, Result};
use schemars::{JsonSchema, schema_for};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::OnceLock;

pub const CATALOG_VERSION: u32 = 18;

mod context;
pub use context::{Context, forbidden, input, output};

// Only grants actually exercised by a successful command (including
// optional disclosures) must still hold when its receipt is replayed.
tokio::task_local! {static USED:std::cell::RefCell<BTreeSet<String>>;}
pub fn with_grants<T>(run: impl FnOnce() -> Result<T>) -> Result<(T, BTreeSet<String>)> {
    USED.sync_scope(Default::default(), || {
        let output = run()?;
        Ok((output, USED.with(|set| set.take())))
    })
}
fn record_grants(names: &[&str]) {
    let _ = USED.try_with(|set| {
        set.borrow_mut()
            .extend(names.iter().copied().map(String::from))
    });
}

// The Android engine uses the dispatch table without generating MCP schemas.
// A command returns the shared single-record receipt unless it names another.
macro_rules! command_catalog {
    ($($access:ident $op:ident($args:ty) $(-> $out:ty)? => $description:literal;)*) => {
        pub fn tools() -> Vec<$crate::registry::Tool> {
            vec![$($crate::registry::Tool::$access::<$args, $crate::registry::receipt!($($out)?)>(stringify!($op), $description)),*]
        }
    };
}
macro_rules! receipt {
    () => {
        Change
    };
    ($out:ty) => {
        $out
    };
}
pub(crate) use {command_catalog, receipt};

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
        if !matches!(kind, "read" | "selection") {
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
        all.push(Tool::new::<crate::queries::display::Show, crate::display::Reply>(
            "show_on_device",
            "Ask one visible Planner screen to open Lists, Day, Calendar, task details or a task’s checklist. For task or checklist, supply only task_id as the destination. On Lists, Day or Calendar use view for a saved view or filter for custom rules, including has_time_slot, min_estimate_minutes, max_estimate_minutes or no_estimate. Omitting both starts from Everything. Set focus to override the saved opening preference. On Day, add has_time_slot at the top level to show only timed or untimed rows. Repeat filters on follow-up requests. The owner can defer or dismiss a request while editing. Does not change planning data.",
            "display",
        ));
        all.push(Tool::new::<crate::selection::Request, crate::selection::Reply>(
            "get_selection",
            "Read tasks the owner selected in Lists or Day on a paired device. Requires Custom selection access, list_tasks and, for Day, get_day_list. Use only at the owner's request. Name the device and tasks. Ask before acting if confirm is true, the request is ambiguous, or deleting. Use move_day_entries for a Day move and finish_day_entry to check a routine date.",
            "selection",
        ));
        all
    })
}
pub fn tool(name: &str) -> Result<&'static Tool> {
    tools()
        .iter()
        .find(|t| t.name == name)
        .ok_or_else(|| Error::new("not_found", "Unknown operation"))
}

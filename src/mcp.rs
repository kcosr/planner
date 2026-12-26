//! Stateless MCP Streamable HTTP, with the same operation registry as the CLI.
use crate::{
    auth::{self, Channel, Key},
    db::Database,
    model::{Error, Result},
    registry,
};
use axum::{
    Json,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use rmcp::model::{
    CallToolRequestParams, CallToolResult, ContentBlock, Implementation, InitializeRequestParams,
    InitializeResult, ProtocolVersion, RequestId, ServerCapabilities, Tool, ToolAnnotations,
};
use serde_json::{Value, json};
fn transport(headers: &HeaderMap) -> Result<()> {
    let mime = headers
        .get(header::CONTENT_TYPE)
        .and_then(|x| x.to_str().ok())
        .unwrap_or("");
    if !mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .eq_ignore_ascii_case("application/json")
    {
        return Err(Error::invalid("Send application/json"));
    }
    if headers.contains_key("mcp-session-id") {
        return Err(Error::invalid("Planner uses stateless MCP"));
    }
    if let Some(v) = headers.get("mcp-protocol-version")
        && !matches!(v.as_bytes(), b"2025-11-25" | b"2025-06-18" | b"2025-03-26")
    {
        return Err(Error::invalid("Unsupported MCP version"));
    }
    Ok(())
}
fn rpc(id: &Value, result: Value) -> Response {
    Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
}
fn fault(id: &Value, code: i32, message: &str) -> Response {
    Json(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})).into_response()
}

fn definition(t: &registry::Tool) -> Tool {
    let mut hints = ToolAnnotations::new();
    hints.read_only_hint = Some(matches!(t.kind, "read" | "selection"));
    hints.destructive_hint = Some(t.kind == "delete");
    hints.idempotent_hint = Some(true);
    hints.open_world_hint = Some(false);
    Tool::new(
        t.name,
        t.description,
        t.input_schema.as_object().unwrap().clone(),
    )
    .with_raw_output_schema(t.output_schema.as_object().unwrap().clone().into())
    .with_annotations(hints)
}

fn tool_result(result: Result<Value>) -> CallToolResult {
    let (mut reply, value) = match result {
        Ok(v) => {
            let msg = if let Some(message) = v["message"].as_str() {
                message.to_owned()
            } else if let Some(rows) = v["rows"].as_array() {
                format!(
                    "Returned {} rows.{}",
                    rows.len(),
                    if v["next_cursor"].is_string() {
                        " Continue with next_cursor."
                    } else {
                        ""
                    }
                )
            } else if let Some(tasks) = v["tasks"].as_array() {
                let changed = tasks.iter().filter(|t| t["changed"] == true).count();
                format!("Saved {changed} of {} tasks.", tasks.len())
            } else {
                format!(
                    "{} {}",
                    v["title"]
                        .as_str()
                        .or(v["kind"].as_str())
                        .unwrap_or("Completed"),
                    v["id"].as_str().unwrap_or("")
                )
            };
            (CallToolResult::success(vec![ContentBlock::text(msg)]), v)
        }
        Err(e) => (
            CallToolResult::error(vec![ContentBlock::text(e.message.clone())]),
            json!({"error":e}),
        ),
    };
    reply.result_type = None;
    reply.structured_content = Some(value);
    reply
}
pub async fn handle(db: &Database, headers: &HeaderMap, body: &[u8]) -> Result<Response> {
    let key = Key::parse(headers)?;
    if key.channel != Channel::Agent {
        return Err(auth::forbidden());
    }
    let actor = key.verify(&mut *db.pool.acquire().await?).await?;
    let grants = actor.grants.ok_or_else(auth::forbidden)?;
    transport(headers)?;
    let Ok(request) = serde_json::from_slice::<Value>(body) else {
        return Ok(fault(&Value::Null, -32700, "Parse error"));
    };
    let id = &request["id"];
    if request["jsonrpc"] != "2.0"
        || request
            .get("id")
            .is_some_and(|v| serde_json::from_value::<RequestId>(v.clone()).is_err())
    {
        return Ok(fault(&Value::Null, -32600, "Invalid request"));
    }
    let params = request.get("params").cloned().unwrap_or(json!({}));
    let bad = || fault(id, -32602, "Invalid parameters");
    let Some(method) = request["method"].as_str() else {
        return Ok(fault(id, -32600, "Invalid request"));
    };
    if id.is_null() {
        return if method.starts_with("notifications/") {
            Ok(StatusCode::ACCEPTED.into_response())
        } else {
            Ok(fault(id, -32600, "Expected a request ID"))
        };
    }
    let result = match method {
        "initialize" => {
            let Ok(init) = serde_json::from_value::<InitializeRequestParams>(params) else {
                return Ok(bad());
            };
            let version = match init.protocol_version {
                v if v.as_str() == "2025-06-18" || v.as_str() == "2025-03-26" => v,
                _ => ProtocolVersion::V_2025_11_25,
            };
            json!(InitializeResult::new(ServerCapabilities::builder().enable_tools().build())
                .with_protocol_version(version)
                .with_server_info(Implementation::new("planner",env!("CARGO_PKG_VERSION")))
                .with_instructions("A task stays in its home list. Day list entries and scheduled sessions are independent placements. Use query_view with layout agenda and a date (default today) for Day with All selected. To match Open or Done, keep events and filter task placements by done (requires list_tasks). Use has_time_slot on query_view (agenda) and show_on_device (day) for timed rows (true) or Day tasks without a session on that date (false). For a saved view or a custom display filter, has_time_slot checks unfinished slots on any date in Lists, the original booking in Missed and each date in Day and Calendar. In the agenda, a finished session counts as done even if the parent task is open. A checked Day routine alone does not finish the session. For all untimed entries including scheduled tasks use get_day_list. Use search for discovery. Use a fresh operation_id UUID per write and reuse it unchanged on retries. Use the returned revision on the next edit."))
        }
        "ping" => json!({}),
        "tools/list" => {
            let visible = registry::tools()
                .iter()
                .filter(|t| grants.contains(t.name))
                .map(definition)
                .collect::<Vec<_>>();
            json!({"tools":visible})
        }
        "tools/call" => {
            let Ok(call) = serde_json::from_value::<CallToolRequestParams>(params) else {
                return Ok(bad());
            };
            if !grants.contains(call.name.as_ref() as &str) {
                return Ok(fault(id, -32602, "Unknown tool"));
            }
            let args = Value::Object(call.arguments.unwrap_or_default());
            let result = crate::operations::run(db, &key, &call.name, args).await;
            let out = tool_result(result);
            if let Some(v) = &out.structured_content {
                registry::tool(&call.name)?.validate_output(v)?;
            }
            json!(out)
        }
        _ => return Ok(fault(id, -32601, "Method not found")),
    };
    Ok(rpc(id, result))
}

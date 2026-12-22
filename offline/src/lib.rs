//! Stateless native entry point. Android owns the SQLite transaction, the clock,
//! and all network I/O. Only the planning domain is linked into the APK.
#[path = "../../src/import.rs"]
mod additions;
#[path = "../../src/batch.rs"]
mod batch;
#[path = "../../src/changes/rules.rs"]
pub mod changes;
#[path = "../../src/commands/mod.rs"]
mod commands;
pub mod import;
#[path = "../../src/links.rs"]
mod links;
#[path = "../../src/model.rs"]
pub mod model;
pub mod registry;
pub mod replica;
pub mod rules;
#[path = "../../src/time/mod.rs"]
pub mod time;

mod db {
    pub use crate::model::normalize;
}

use jni::{
    JNIEnv,
    objects::{JByteArray, JClass},
    sys::jbyteArray,
};
use serde_json::json;

fn run(bytes: &[u8]) -> Vec<u8> {
    replica::run_bytes(bytes).unwrap_or_else(|error| {
        serde_json::to_vec(&json!({"error":error})).expect("a JSON value is serializable")
    })
}

// JNI byte arrays carry ordinary UTF-8, including NUL and supplementary
// characters in notes. Never unwind through the JVM or return partial state.
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_planner_app_Engine_run(
    env: JNIEnv,
    _: JClass,
    request: JByteArray,
) -> jbyteArray {
    let Ok(bytes) = env.convert_byte_array(request) else {
        return std::ptr::null_mut();
    };
    let result = std::panic::catch_unwind(|| run(&bytes)).unwrap_or_else(|_| {
        br#"{"error":{"code":"internal","message":"Planner could not complete this operation."}}"#.to_vec()
    });
    env.byte_array_from_slice(&result)
        .map_or(std::ptr::null_mut(), JByteArray::into_raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn state_is_a_separate_frame_only_for_successful_writes() {
        let created = run(br#"{"now":0,"state":null,"op":"init","arg":{"zone":"UTC"}}"#);
        let mut frames = created.split(|b| *b == b'\n');
        let header: Value = serde_json::from_slice(frames.next().unwrap()).unwrap();
        assert_eq!(header["status"]["mode"], "local");
        assert!(header.get("state").is_none());
        let mut state: Value = serde_json::from_slice(frames.next().unwrap()).unwrap();
        assert!(frames.next().is_none());
        let name = "two\nlines 串 📎";
        state["working"]["lists"][0]["name"] = json!(name);
        let mut request = json!({"now":0,"state":state,"op":"snapshot","arg":{}});
        let read = run(request.to_string().as_bytes());
        assert!(!read.contains(&b'\n'));
        let response: Value = serde_json::from_slice(&read).unwrap();
        assert_eq!(response["result"]["lists"][0]["name"], name);
        request["op"] = json!("edit");
        for error in [run(request.to_string().as_bytes()), run(b"invalid")] {
            assert!(!error.contains(&b'\n'));
            assert!(serde_json::from_slice::<Value>(&error).unwrap()["error"].is_object());
        }
    }
}

//! Single-request adapter for browser integration tests. The harness owns the
//! SQLite record and reads the same result and optional state frames as JNI.
use std::io::{self, Read, Write};

fn main() -> io::Result<()> {
    let mut request = Vec::new();
    io::stdin().read_to_end(&mut request)?;
    let bytes = planner_offline::replica::run_bytes(&request)
        .unwrap_or_else(|error| serde_json::json!({"error":error}).to_string().into_bytes());
    io::stdout().write_all(&bytes)
}

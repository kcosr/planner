//! A phone only runs owner operations. There is no MCP tool catalog and no
//! agent permission receipt to record. Commands still use the same Context.
#[path = "../../src/registry/context.rs"]
mod context;
pub use context::{Context, forbidden, input, output};

fn record_grants(_: &[&str]) {
    unreachable!("native owner operations never have agent grants")
}

macro_rules! command_catalog {
    ($($command:tt)*) => {};
}
pub(crate) use command_catalog;

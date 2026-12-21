//! Native attempts can include a large, indivisible phone-only import.
//! Authenticate first. Stage larger attempts in an anonymous file, validate
//! the transfer, then apply the usual transaction with a fresh authority check.
use crate::model::{Error, Result};
use axum::{
    body::{Body, HttpBody, to_bytes},
    extract::Request,
    http::header,
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{future::poll_fn, io::BufReader, pin::Pin, time::Duration};
use tokio::{
    fs::File,
    io::{AsyncSeekExt, AsyncWriteExt, BufWriter},
};
use uuid::Uuid;

pub const LIMIT: usize = 16 * 1024 * 1024;

struct Transfer {
    operation: Uuid,
    hash: String,
}

fn incomplete() -> Error {
    let mut error = Error::new(
        "storage_error",
        "The transfer was interrupted. Retry the same change.",
    );
    error.retryable = true;
    error
}

fn staging(_: std::io::Error) -> Error {
    let mut error = Error::new(
        "storage_error",
        "Could not stage this change. Check free space on the server and retry.",
    );
    error.retryable = true;
    error
}

pub async fn receive(request: Request) -> Result<Value> {
    let (parts, body) = request.into_parts();
    let headers = parts.headers;
    let header = |name| headers.get(name).and_then(|v| v.to_str().ok());
    if !header(header::CONTENT_TYPE).is_some_and(|s| {
        s.split(';')
            .next()
            .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"))
    }) {
        return Err(Error::invalid("Expected a JSON request."));
    }
    let transfer = match (
        headers.get("x-planner-operation"),
        headers.get("x-planner-sha256"),
    ) {
        (None, None) => None,
        (Some(operation), Some(digest)) => {
            let operation = operation
                .to_str()
                .ok()
                .and_then(|s| s.parse().ok())
                .ok_or_else(|| Error::invalid("Expected the transfer's operation ID."))?;
            let hash = digest
                .to_str()
                .ok()
                .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or_else(|| Error::invalid("Expected a SHA-256 transfer digest."))?
                .to_ascii_lowercase();
            Some(Transfer { operation, hash })
        }
        _ => {
            return Err(Error::invalid(
                "Provide both the operation ID and transfer digest.",
            ));
        }
    };
    let length = header(header::CONTENT_LENGTH).and_then(|v| v.parse::<u64>().ok());
    let invalid = || Error::invalid("Expected a complete JSON sync request.");
    let large = || {
        Error::new(
            "request_too_large",
            "Large changes need a length, operation ID and SHA-256 digest.",
        )
    };
    let value: Value = if let Some(n) = length.filter(|n| *n > LIMIT as u64) {
        let expected = transfer.as_ref().ok_or_else(large)?;
        let file = stage(body, n, expected).await?;
        tokio::task::spawn_blocking(move || serde_json::from_reader(BufReader::new(file)))
            .await
            .map_err(|_| incomplete())?
            .map_err(|error| {
                if error.is_io() {
                    incomplete()
                } else {
                    invalid()
                }
            })?
    } else {
        let bytes = to_bytes(body, LIMIT).await.map_err(|_| large())?;
        if transfer
            .as_ref()
            .is_some_and(|t| hex::encode(Sha256::digest(&bytes)) != t.hash)
        {
            return Err(incomplete());
        }
        serde_json::from_slice(&bytes).map_err(|_| invalid())?
    };
    if let Some(expected) = transfer
        && value["operation_id"]
            .as_str()
            .and_then(|id| id.parse().ok())
            != Some(expected.operation)
    {
        return Err(Error::invalid(
            "The transfer used a different operation ID.",
        ));
    }
    Ok(value)
}

async fn stage(mut body: Body, mut remaining: u64, transfer: &Transfer) -> Result<std::fs::File> {
    const CHUNK: usize = 64 * 1024;
    let file = File::from_std(tempfile::tempfile().map_err(staging)?);
    let mut writer = BufWriter::with_capacity(CHUNK, file);
    let mut digest = Sha256::new();
    // No upload ID or server state outlives the request. EOF, cancellation
    // or an idle client all release the file, including on a failed digest.
    while let Some(frame) = tokio::time::timeout(
        Duration::from_secs(60),
        poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)),
    )
    .await
    .map_err(|_| incomplete())?
    {
        let Ok(bytes) = frame.map_err(|_| incomplete())?.into_data() else {
            continue;
        };
        remaining = remaining
            .checked_sub(bytes.len() as u64)
            .ok_or_else(incomplete)?;
        for chunk in bytes.chunks(CHUNK) {
            digest.update(chunk);
            writer.write_all(chunk).await.map_err(staging)?;
        }
    }
    if remaining != 0 || hex::encode(digest.finalize()) != transfer.hash {
        return Err(incomplete());
    }
    writer.flush().await.map_err(staging)?;
    let mut file = writer.into_inner();
    file.rewind().await.map_err(staging)?;
    Ok(file.into_std().await)
}

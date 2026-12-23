//! A candidate address must prove it knows this registration before the phone
//! sends a bearer. No planning data, session or authority is issued here.
use super::Service;
use crate::model::{Error, Result};
use axum::{
    Json,
    extract::{FromRequest, Request, State},
    http::{StatusCode, header},
};
use chrono::Utc;
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::Sha256;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

const SKEW: u64 = 300;
const WINDOW: Duration = Duration::from_secs(10);
const MAX_ATTEMPTS: usize = 80;
const REQUEST: &[u8] = b"planner/address/v1/request";
const RESPONSE: &[u8] = b"planner/address/v1/response";

fn refused() -> Error {
    Error::new("unauthorized", "Couldn’t verify this device.")
}

#[derive(Clone, Default)]
pub(super) struct Checks(Arc<Mutex<Recent>>);

#[derive(Default)]
struct Recent {
    attempts: Vec<Instant>,
    accepted: HashMap<[u8; 32], Instant>,
}

impl Checks {
    // A single owner can have several phones and a burst of foreground
    // requests. Bound the total work without keeping state per untrusted ID.
    fn admit(&self) -> Result<()> {
        let mut recent = self.0.lock().unwrap();
        let now = Instant::now();
        recent
            .attempts
            .retain(|at| now.duration_since(*at) < WINDOW);
        if recent.attempts.len() >= MAX_ATTEMPTS {
            let mut error = Error::new("rate_limited", "Try verifying the address again shortly.");
            error.retryable = true;
            return Err(error);
        }
        recent.attempts.push(now);
        Ok(())
    }

    fn accept_once(&self, proof: [u8; 32]) -> Result<()> {
        // Only authenticated proofs enter this set. Keep them for both
        // sides of the clock tolerance, bounded by the admission rate.
        let mut recent = self.0.lock().unwrap();
        let now = Instant::now();
        recent
            .accepted
            .retain(|_, at| now.duration_since(*at).as_secs() <= 2 * SKEW);
        if recent.accepted.insert(proof, now).is_some() {
            return Err(refused());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Challenge {
    device_id: Uuid,
    #[serde(deserialize_with = "hex32")]
    nonce: [u8; 32],
    issued_at: i64,
    #[serde(deserialize_with = "hex32")]
    proof: [u8; 32],
}

fn hex32<'de, D: Deserializer<'de>>(value: D) -> std::result::Result<[u8; 32], D::Error> {
    use serde::de::Error;
    let text = String::deserialize(value)?;
    if text.bytes().any(|b| b.is_ascii_uppercase()) {
        return Err(D::Error::custom("Expected lowercase hex"));
    }
    hex::FromHex::from_hex(text).map_err(D::Error::custom)
}

#[derive(Serialize)]
pub(super) struct Proof {
    epoch: Uuid,
    seq: i64,
    revoked: bool,
    proof: String,
}

impl Challenge {
    // HKDF-Expand uses SHA-256 of a random native credential as its PRK.
    // Fixed-width fields in network byte order, independent of JSON encoding.
    fn mac(&self, kdf: &Hkdf<Sha256>, purpose: &[u8]) -> Hmac<Sha256> {
        let mut key = [0; 32];
        kdf.expand(purpose, &mut key).expect("one SHA-256 block");
        let mut mac = Hmac::new_from_slice(&key).expect("valid HMAC key");
        mac.update(self.device_id.as_bytes());
        mac.update(&self.nonce);
        mac.update(&self.issued_at.to_be_bytes());
        mac
    }

    fn answer(&self, hash: Option<&[u8]>, epoch: &str, seq: i64, revoked: bool) -> Result<Proof> {
        // Do the same MAC verification for a missing or non-device ID.
        let kdf = Hkdf::from_prk(hash.unwrap_or(&[0; 32])).map_err(|_| refused())?;
        self.mac(&kdf, REQUEST)
            .verify_slice(&self.proof)
            .map_err(|_| refused())?;
        if hash.is_none() {
            return Err(refused());
        }

        let epoch = Uuid::parse_str(epoch)
            .map_err(|_| Error::new("invalid_record", "Invalid database identifier"))?;
        let mut mac = self.mac(&kdf, RESPONSE);
        mac.update(epoch.as_bytes());
        mac.update(&seq.to_be_bytes());
        mac.update(&[u8::from(revoked)]);
        Ok(Proof {
            epoch,
            seq,
            revoked,
            proof: hex::encode(mac.finalize().into_bytes()),
        })
    }
}

pub(super) async fn verify(State(s): State<Service>, req: Request) -> Result<Json<Proof>> {
    s.checks.admit()?;
    if [header::AUTHORIZATION, header::COOKIE, header::ORIGIN]
        .iter()
        .any(|h| req.headers().contains_key(h))
    {
        return Err(refused());
    }
    let Json(request) = tokio::time::timeout(WINDOW, Json::<Challenge>::from_request(req, &s))
        .await
        .map_err(|_| refused())?
        .map_err(|e| {
            if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
                Error::new("request_too_large", "Address checks must fit in 1 KiB.")
            } else {
                refused()
            }
        })?;

    // A single SQLite snapshot includes the current history and registration.
    // Only token_hash for a device can verify a proof, never web_hash or an agent.
    let (hash, epoch, seq, revoked): (Option<Vec<u8>>, String, i64, bool) = sqlx::query_as(
        "SELECT d.token_hash, m.epoch, m.seq, d.revoked IS NOT NULL
         FROM meta m LEFT JOIN devices d ON d.id=? AND d.kind='device'",
    )
    .bind(request.device_id.to_string())
    .fetch_one(&s.db.pool)
    .await?;
    if Utc::now().timestamp().abs_diff(request.issued_at) > SKEW {
        return Err(refused());
    }
    let proof = request.answer(hash.as_deref(), &epoch, seq, revoked)?;
    s.checks.accept_once(request.proof)?;
    Ok(Json(proof))
}

#[cfg(test)]
mod tests;

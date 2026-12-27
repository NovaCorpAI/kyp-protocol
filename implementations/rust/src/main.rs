//! kyp-verify-rs: an independent KYP v0 verifier written from `spec/kyp-v0.md` only.
//!
//! Reads one JSON request on stdin, writes one JSON answer on stdout, exits 0.
//! Section numbers in comments refer to the specification.

use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::{json, Map, Number, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{Read, Write};

const MALFORMED: &str = "KYP_MALFORMED";
const INCONSISTENT: &str = "KYP_INCONSISTENT";
const HASH_MISMATCH: &str = "KYP_HASH_MISMATCH";
const UNSUPPORTED_VERSION: &str = "KYP_UNSUPPORTED_VERSION";
const UNTRUSTED_EVALUATOR: &str = "KYP_UNTRUSTED_EVALUATOR";
const BAD_SIGNATURE: &str = "KYP_BAD_SIGNATURE";
const NOT_YET_VALID: &str = "KYP_NOT_YET_VALID";
const EXPIRED: &str = "KYP_EXPIRED";
const BLOCKED: &str = "KYP_BLOCKED";
const HOLD_PENDING: &str = "KYP_HOLD_PENDING";
const PAYMENT_MISMATCH: &str = "KYP_PAYMENT_MISMATCH";
const OFFER_MISMATCH: &str = "KYP_OFFER_MISMATCH";
const LEVEL_TOO_LOW: &str = "KYP_LEVEL_TOO_LOW";
const REPLAYED: &str = "KYP_REPLAYED";
/// Not a code of the specification: the request itself (not the verdict) cannot be used.
// Section 6.1: a request this program cannot read is answered as malformed.
const BAD_REQUEST: &str = "KYP_MALFORMED";

const VERDICT_V: &str = "kyp-verdict-0";
const INCIDENTS_V: &str = "kyp-incidents-0";
const SKEW_SECONDS: i64 = 60;
const MAX_SAFE: u64 = (1 << 53) - 1;

type Code = &'static str;

// ---------------------------------------------------------------- canonical JSON (RFC 8785)

fn jcs_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// ECMAScript `Number.prototype.toString`, as RFC 8785 section 3.2.2.3 requires.
fn jcs_number(n: &Number, out: &mut String) {
    // Integers every double represents exactly print as themselves.
    if let Some(u) = n.as_u64() {
        if u <= MAX_SAFE {
            out.push_str(&u.to_string());
            return;
        }
    } else if let Some(i) = n.as_i64() {
        if i.unsigned_abs() <= MAX_SAFE {
            out.push_str(&i.to_string());
            return;
        }
    }
    // Everything else goes through the double, as a JSON parser in ECMAScript would read it.
    let f = n.as_f64().unwrap_or(0.0);
    if f == 0.0 || !f.is_finite() {
        out.push('0'); // also "-0"; non finite values cannot come out of a JSON parser
    } else {
        out.push_str(ryu_js::Buffer::new().format(f));
    }
}

fn jcs(v: &Value, out: &mut String) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(n) => jcs_number(n, out),
        Value::String(s) => jcs_string(s, out),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                jcs(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            // RFC 8785 sorts property names by UTF-16 code units, not by UTF-8 bytes.
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                jcs_string(k, out);
                out.push(':');
                jcs(&map[k.as_str()], out);
            }
            out.push('}');
        }
    }
}

fn canonical(v: &Value) -> String {
    let mut out = String::new();
    jcs(v, &mut out);
    out
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest.iter() {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

// ---------------------------------------------------------------- field helpers

/// An object that carries every `required` key and nothing outside `required` + `optional`.
fn closed<'a>(v: &'a Value, required: &[&str], optional: &[&str]) -> Option<&'a Map<String, Value>> {
    let map = v.as_object()?;
    if required.iter().any(|k| !map.contains_key(*k)) {
        return None;
    }
    if map.keys().any(|k| !required.contains(&k.as_str()) && !optional.contains(&k.as_str())) {
        return None;
    }
    Some(map)
}

/// A non empty string.
fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

/// An optional non empty string: `Some(None)` when absent, `None` when present and invalid.
fn opt_text<'a>(map: &'a Map<String, Value>, key: &str) -> Option<Option<&'a str>> {
    match map.get(key) {
        None => Some(None),
        Some(v) => text(v).map(Some),
    }
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn sha256_field(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| is_sha256_hex(s))
}

fn opt_sha256<'a>(map: &'a Map<String, Value>, key: &str) -> Option<Option<&'a str>> {
    match map.get(key) {
        None => Some(None),
        Some(v) => sha256_field(v).map(Some),
    }
}

/// A non negative safe integer. `1.0` and `1e0` are the integer 1, as in ECMAScript and in
/// JSON Schema; they canonicalize to `1`.
fn safe_uint(v: &Value) -> Option<u64> {
    let n = match v {
        Value::Number(n) => n,
        _ => return None,
    };
    if let Some(u) = n.as_u64() {
        return (u <= MAX_SAFE).then_some(u);
    }
    if n.as_i64().is_some() {
        return None; // negative
    }
    let f = n.as_f64()?;
    (f.is_finite() && f >= 0.0 && f.fract() == 0.0 && f <= MAX_SAFE as f64).then_some(f as u64)
}

/// A decimal integer string with no sign and no leading zero.
fn is_amount(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) && (s == "0" || !s.starts_with('0'))
}

fn one_of<'a>(v: &'a Value, allowed: &[&str]) -> Option<&'a str> {
    v.as_str().filter(|s| allowed.contains(s))
}

// ---------------------------------------------------------------- time

/// An instant: seconds since 1970-01-01T00:00:00Z and nanoseconds. Ordered field by field.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Instant {
    secs: i64,
    nanos: u32,
}

impl Instant {
    fn plus_seconds(self, s: i64) -> Instant {
        Instant { secs: self.secs.saturating_add(s), nanos: self.nanos }
    }
    fn total_nanos(self) -> i128 {
        self.secs as i128 * 1_000_000_000 + self.nanos as i128
    }
}

fn days_in_month(y: i64, m: i64) -> i64 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
    }
}

/// Days since 1970-01-01 in the proleptic Gregorian calendar.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parses a timestamp. Strict (4.1): exactly `YYYY-MM-DDThh:mm:ssZ` with an optional fraction
/// of one to nine digits. Lenient (the verifier's own clock, `context.now`): any RFC 3339
/// time, so also a numeric offset, lowercase `t`/`z` and a longer fraction (truncated).
fn parse_time(s: &str, lenient: bool) -> Option<Instant> {
    let b = s.as_bytes();
    if b.len() < 20 {
        return None;
    }
    let num = |at: usize, len: usize| -> Option<i64> {
        let mut v = 0i64;
        for i in at..at + len {
            let c = *b.get(i)?;
            if !c.is_ascii_digit() {
                return None;
            }
            v = v * 10 + (c - b'0') as i64;
        }
        Some(v)
    };
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 2)?, num(8, 2)?, num(11, 2)?, num(14, 2)?, num(17, 2)?);
    if b[4] != b'-' || b[7] != b'-' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    if !(b[10] == b'T' || (lenient && b[10] == b't')) {
        return None;
    }
    let mut i = 19;
    let mut nanos: u32 = 0;
    if b[i] == b'.' {
        i += 1;
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            if i - start < 9 {
                nanos = nanos * 10 + (b[i] - b'0') as u32;
            }
            i += 1;
        }
        let digits = i - start;
        if digits == 0 || (!lenient && digits > 9) {
            return None;
        }
        for _ in digits..9 {
            nanos *= 10;
        }
    }
    let rest = &b[i..];
    let offset = if rest == b"Z" || (lenient && rest == b"z") {
        0
    } else if lenient && rest.len() == 6 && (rest[0] == b'+' || rest[0] == b'-') && rest[3] == b':' {
        let (oh, om) = (num(i + 1, 2)?, num(i + 4, 2)?);
        if oh > 23 || om > 59 {
            return None;
        }
        let secs = oh * 3600 + om * 60;
        if rest[0] == b'-' {
            -secs
        } else {
            secs
        }
    } else {
        return None;
    };
    // Section 4.1: years 0001 to 9999.
    if y < 1 || !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo) || h > 23 || mi > 59 || se > 59 {
        return None;
    }
    let secs = days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + se - offset;
    Some(Instant { secs, nanos })
}

fn timestamp(v: &Value) -> Option<Instant> {
    parse_time(v.as_str()?, false)
}

// ---------------------------------------------------------------- signature

/// True when `signature` is an Ed25519 signature by `key` over `prefix LF hash` (4.4).
/// A key or a signature that does not decode, or has the wrong length, does not verify.
fn signature_verifies(key_b64: &str, signature_b64: &str, prefix: &str, hash: &str) -> bool {
    let key: [u8; 32] = match STANDARD.decode(key_b64).ok().and_then(|k| k.try_into().ok()) {
        Some(k) => k,
        None => return false,
    };
    let sig: [u8; 64] = match STANDARD.decode(signature_b64).ok().and_then(|s| s.try_into().ok()) {
        Some(s) => s,
        None => return false,
    };
    let key = match VerifyingKey::from_bytes(&key) {
        Ok(k) => k,
        Err(_) => return false,
    };
    let mut message = Vec::with_capacity(prefix.len() + 1 + hash.len());
    message.extend_from_slice(prefix.as_bytes());
    message.push(0x0A);
    message.extend_from_slice(hash.as_bytes());
    key.verify(&message, &Signature::from_bytes(&sig)).is_ok()
}

/// The relying party's own list (4.5). Keys are compared as text.
fn is_trusted(context: &Value, key: &str) -> bool {
    context
        .get("trustedKeys")
        .and_then(Value::as_array)
        .map(|keys| keys.iter().any(|k| k.as_str() == Some(key)))
        .unwrap_or(false)
}

fn context_now(context: &Value) -> Result<Instant, Code> {
    context.get("now").and_then(Value::as_str).and_then(|s| parse_time(s, true)).ok_or(BAD_REQUEST)
}

/// `{ body, hash, signature }`, shared by verdicts and incident reports.
fn envelope(doc: &Value) -> Option<(&Value, &str, &str)> {
    let env = closed(doc, &["body", "hash", "signature"], &[])?;
    Some((&env["body"], sha256_field(&env["hash"])?, text(&env["signature"])?))
}

fn evaluator_key(v: &Value) -> Option<&str> {
    let ev = closed(v, &["id", "alg", "key"], &[])?;
    text(&ev["id"])?;
    if ev["alg"].as_str() != Some("ed25519") {
        return None;
    }
    text(&ev["key"])
}

// ---------------------------------------------------------------- verdict (sections 4 and 6)

struct Verdict<'a> {
    v: &'a str,
    id: &'a str,
    issued_at: Instant,
    expires_at: Instant,
    decision: &'a str,
    level: u64,
    /// (type, result) of each check, in order.
    checks: Vec<(&'a str, &'a str)>,
    key: &'a str,
    payer: &'a str,
    payee_account: &'a str,
    amount_value: &'a str,
    amount_asset: &'a str,
    amount_decimals: u64,
    rail_protocol: &'a str,
    rail_network: &'a str,
    offer_hash: Option<&'a str>,
    /// (route, account) when `hold` is present.
    hold: Option<(&'a str, Option<&'a str>)>,
}

/// Everything 4.1 to 4.7 state about one field or about the shape. `None` is `KYP_MALFORMED`.
fn parse_verdict_body(body: &Value) -> Option<Verdict<'_>> {
    let b = closed(
        body,
        &[
            "v", "id", "issuedAt", "expiresAt", "decision", "level", "checks", "evaluator", "payer", "payee",
            "amount", "rail", "policyHash",
        ],
        &["offerHash", "mandateRef", "binding", "hold", "supersedes"],
    )?;

    // Any non-empty string is a well formed `v`; one this verifier does not implement is step 2's.
    let v = text(&b["v"])?;

    let id = b["id"].as_str()?;
    if id.len() < 22 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') {
        return None;
    }

    let issued_at = timestamp(&b["issuedAt"])?;
    let expires_at = timestamp(&b["expiresAt"])?;
    if expires_at <= issued_at {
        return None;
    }

    let decision = one_of(&b["decision"], &["allow", "hold", "block"])?;
    let level = safe_uint(&b["level"]).filter(|l| *l <= 2)?;

    let list = b["checks"].as_array()?;
    if list.is_empty() {
        return None;
    }
    let mut checks = Vec::with_capacity(list.len());
    let mut seen = HashSet::new();
    for item in list {
        let c = closed(item, &["type", "result"], &["code"])?;
        let kind = text(&c["type"])?;
        let result = one_of(&c["result"], &["pass", "flag", "fail"])?;
        let code = opt_text(c, "code")?;
        if result != "pass" && code.is_none() {
            return None;
        }
        if !seen.insert(kind) {
            return None;
        }
        checks.push((kind, result));
    }

    let key = evaluator_key(&b["evaluator"])?;
    let payer = text(&b["payer"])?;

    let payee = closed(&b["payee"], &["account"], &["domain"])?;
    let payee_account = text(&payee["account"])?;
    opt_text(payee, "domain")?;

    let amount = closed(&b["amount"], &["value", "asset", "decimals"], &[])?;
    let amount_value = amount["value"].as_str().filter(|s| is_amount(s))?;
    let amount_asset = text(&amount["asset"])?;
    let amount_decimals = safe_uint(&amount["decimals"]).filter(|d| *d <= 38)?;

    let rail = closed(&b["rail"], &["protocol", "network"], &[])?;
    let rail_protocol = text(&rail["protocol"])?;
    let rail_network = text(&rail["network"])?;

    sha256_field(&b["policyHash"])?;
    let offer_hash = opt_sha256(b, "offerHash")?;
    opt_text(b, "mandateRef")?;
    opt_sha256(b, "supersedes")?;

    if let Some(binding) = b.get("binding") {
        let bind = closed(binding, &["type", "payloadHash"], &[])?;
        text(&bind["type"])?;
        sha256_field(&bind["payloadHash"])?;
    }

    let hold = match b.get("hold") {
        None => None,
        Some(h) => {
            let h = closed(h, &["route", "ref"], &["account"])?;
            let route = one_of(&h["route"], &["human", "escrow"])?;
            text(&h["ref"])?;
            let account = opt_text(h, "account")?;
            if route == "escrow" && account.is_none() {
                return None;
            }
            Some((route, account))
        }
    };

    Some(Verdict {
        v,
        id,
        issued_at,
        expires_at,
        decision,
        level,
        checks,
        key,
        payer,
        payee_account,
        amount_value,
        amount_asset,
        amount_decimals,
        rail_protocol,
        rail_network,
        offer_hash,
        hold,
    })
}

/// The four contradictions of section 6. True when the verdict has none of them.
fn verdict_is_consistent(v: &Verdict) -> bool {
    let has = |kind: &str| v.checks.iter().any(|(t, _)| *t == kind);
    if v.decision == "allow" && v.checks.iter().any(|(_, r)| *r == "fail") {
        return false;
    }
    if v.level >= 1 && !has("payee.verify") {
        return false;
    }
    if v.level >= 2 && !has("intent.match") {
        return false;
    }
    if v.offer_hash.is_some() && !has("offer.match") {
        return false;
    }
    (v.decision == "hold") == v.hold.is_some()
}

/// Step 6: payer, destination, amount and rail equal the payment presented.
fn payment_matches(v: &Verdict, destination: &str, payment: &Value) -> bool {
    let field = |obj: Option<&Value>, key: &str| -> Option<String> {
        obj?.get(key)?.as_str().map(str::to_owned)
    };
    let amount = payment.get("amount");
    let rail = payment.get("rail");
    // Section 6: the presented amount is written as in 4.7, so the same integer is the same
    // text. Leading zeros or a JSON number match nothing. Never a float, never rescaled.
    let same_value = field(amount, "value").as_deref() == Some(v.amount_value);
    field(Some(payment), "payer").as_deref() == Some(v.payer)
        && field(Some(payment), "payee").as_deref() == Some(destination)
        && same_value
        && field(amount, "asset").as_deref() == Some(v.amount_asset)
        && amount.and_then(|a| a.get("decimals")).and_then(safe_uint) == Some(v.amount_decimals)
        && field(rail, "protocol").as_deref() == Some(v.rail_protocol)
        && field(rail, "network").as_deref() == Some(v.rail_network)
}

fn verify_verdict(doc: &Value, context: &Value) -> Result<Value, Code> {
    // Step 0: malformed, then inconsistent.
    let (body, hash, signature) = envelope(doc).ok_or(MALFORMED)?;
    let v = parse_verdict_body(body).ok_or(MALFORMED)?;
    if !verdict_is_consistent(&v) {
        return Err(INCONSISTENT);
    }

    // Step 1: the hash is recomputed from the body that was handed over.
    if sha256_hex(canonical(body).as_bytes()) != hash {
        return Err(HASH_MISMATCH);
    }

    // Step 2.
    if v.v != VERDICT_V {
        return Err(UNSUPPORTED_VERSION);
    }

    // Step 3: trust first, then the signature.
    if !is_trusted(context, v.key) {
        return Err(UNTRUSTED_EVALUATOR);
    }
    if !signature_verifies(v.key, signature, VERDICT_V, hash) {
        return Err(BAD_SIGNATURE);
    }

    // Step 4.
    let now = context_now(context)?;
    if v.issued_at > now.plus_seconds(SKEW_SECONDS) {
        return Err(NOT_YET_VALID);
    }
    if now >= v.expires_at.plus_seconds(SKEW_SECONDS) {
        return Err(EXPIRED);
    }

    // Step 5.
    if v.decision == "block" {
        return Err(BLOCKED);
    }
    let destination = match v.hold {
        Some(("human", _)) => return Err(HOLD_PENDING),
        Some((_, Some(account))) => account,
        _ => v.payee_account,
    };

    // Step 6.
    let payment = context.get("payment").unwrap_or(&Value::Null);
    if !payment_matches(&v, destination, payment) {
        return Err(PAYMENT_MISMATCH);
    }

    // Step 7: only when the relying party holds the offer.
    match context.get("offer") {
        None | Some(Value::Null) => {}
        Some(Value::String(offer)) => {
            if v.offer_hash != Some(sha256_hex(offer.as_bytes()).as_str()) {
                return Err(OFFER_MISMATCH);
            }
        }
        Some(_) => return Err(BAD_REQUEST),
    }

    // Step 8.
    let min_level = match context.get("minLevel") {
        None | Some(Value::Null) => 0,
        Some(m) => safe_uint(m).ok_or(BAD_REQUEST)?,
    };
    if v.level < min_level {
        return Err(LEVEL_TOO_LOW);
    }

    // Step 9.
    let settled = context
        .get("settledIds")
        .and_then(Value::as_array)
        .map(|ids| ids.iter().any(|i| i.as_str() == Some(v.id)))
        .unwrap_or(false);
    if settled {
        return Err(REPLAYED);
    }

    Ok(json!({ "ok": true, "decision": v.decision, "destination": destination }))
}

// ---------------------------------------------------------------- incident report (8.1)

struct Incident<'a> {
    id: &'a str,
    at: Instant,
    counts: bool,
    dismissed: bool,
}

struct Report<'a> {
    v: &'a str,
    key: &'a str,
    issued_at: Instant,
    payer: &'a str,
    state: &'a str,
    count: u64,
    stopped_at: Option<Instant>,
    /// `watchAfter` and `stopAfter` when a rule is present.
    rule: Option<(u64, u64)>,
    incidents: Vec<Incident<'a>>,
}

/// Step 1 of 8.1 for the body. `None` is `KYP_MALFORMED`.
fn parse_report_body(body: &Value) -> Option<Report<'_>> {
    let b = closed(body, &["v", "evaluator", "issuedAt", "payer", "posture", "incidents"], &["rule"])?;
    let v = text(&b["v"])?;
    let key = evaluator_key(&b["evaluator"])?;
    let issued_at = timestamp(&b["issuedAt"])?;
    let payer = text(&b["payer"])?;

    let posture = closed(&b["posture"], &["state", "count"], &["stoppedAt"])?;
    let state = one_of(&posture["state"], &["normal", "watch", "stopped"])?;
    let count = safe_uint(&posture["count"])?;
    let stopped_at = match posture.get("stoppedAt") {
        None => None,
        Some(t) => Some(timestamp(t)?),
    };

    let rule = match b.get("rule") {
        None => None,
        Some(r) => {
            let r = closed(r, &["watchAfter", "stopAfter", "windowMinutes"], &[])?;
            let positive = |k: &str| safe_uint(&r[k]).filter(|n| *n >= 1);
            positive("windowMinutes")?;
            Some((positive("watchAfter")?, positive("stopAfter")?))
        }
    };

    let mut incidents = Vec::new();
    for item in b["incidents"].as_array()? {
        let i = closed(
            item,
            &["id", "at", "code", "kind", "counts"],
            &["payee", "asset", "amount", "verdict", "label"],
        )?;
        let id = text(&i["id"])?;
        let at = timestamp(&i["at"])?;
        let code = i["code"].as_str()?;
        let mut chars = code.bytes();
        if !chars.next().map(|c| c.is_ascii_uppercase()).unwrap_or(false)
            || !chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
        {
            return None;
        }
        one_of(&i["kind"], &["stopped", "deviation"])?;
        let counts = i["counts"].as_bool()?;
        opt_text(i, "payee")?;
        opt_text(i, "asset")?;
        if let Some(a) = i.get("amount") {
            a.as_str().filter(|s| is_amount(s))?;
        }
        opt_sha256(i, "verdict")?;
        let dismissed = match i.get("label") {
            None => false,
            Some(l) => one_of(l, &["confirmed", "dismissed"])? == "dismissed",
        };
        incidents.push(Incident { id, at, counts, dismissed });
    }

    Some(Report { v, key, issued_at, payer, state, count, stopped_at, rule, incidents })
}

/// Step 3 of 8.1.
fn report_is_consistent(r: &Report) -> bool {
    let mut ids = HashSet::new();
    let mut previous: Option<Instant> = None;
    let mut counting: u64 = 0;
    for i in &r.incidents {
        if !ids.insert(i.id) {
            return false; // an incident id twice
        }
        if previous.map(|p| i.at < p).unwrap_or(false) || i.at > r.issued_at {
            return false; // not oldest first, or later than issuedAt
        }
        previous = Some(i.at);
        if i.dismissed && i.counts {
            return false;
        }
        if i.counts {
            counting += 1;
        }
    }
    if r.count > counting {
        return false;
    }
    if (r.state == "stopped") != r.stopped_at.is_some() {
        return false;
    }
    if r.stopped_at.map(|t| t > r.issued_at).unwrap_or(false) {
        return false; // stopped after the report was issued
    }
    match (r.state, r.rule) {
        (_, Some((w, s))) if s < w => false, // a rule that stops before it watches
        ("watch", None) | ("stopped", None) => false,
        ("watch", Some((w, _))) => r.count >= w,
        ("normal", Some((w, _))) => r.count < w,
        _ => true,
    }
}

fn verify_report(doc: &Value, context: &Value) -> Result<Value, Code> {
    // Step 1.
    let (body, hash, signature) = envelope(doc).ok_or(MALFORMED)?;
    let r = parse_report_body(body).ok_or(MALFORMED)?;
    // Step 2.
    if r.v != INCIDENTS_V {
        return Err(UNSUPPORTED_VERSION);
    }
    // Step 3.
    if !report_is_consistent(&r) {
        return Err(INCONSISTENT);
    }
    // Step 4.
    if sha256_hex(canonical(body).as_bytes()) != hash {
        return Err(HASH_MISMATCH);
    }
    // Step 5.
    if !is_trusted(context, r.key) {
        return Err(UNTRUSTED_EVALUATOR);
    }
    // Step 6.
    if !signature_verifies(r.key, signature, INCIDENTS_V, hash) {
        return Err(BAD_SIGNATURE);
    }
    // Step 7.
    let now = context_now(context)?;
    if r.issued_at > now.plus_seconds(SKEW_SECONDS) {
        return Err(NOT_YET_VALID);
    }
    // Step 8: older than the maximum age, with no skew.
    match context.get("maxAgeSeconds") {
        None | Some(Value::Null) => {}
        Some(m) => {
            let seconds = m.as_f64().filter(|s| s.is_finite() && *s >= 0.0).ok_or(BAD_REQUEST)?;
            let max_nanos = (seconds * 1e9) as i128;
            if now.total_nanos() - r.issued_at.total_nanos() > max_nanos {
                return Err(EXPIRED);
            }
        }
    }
    // Step 9.
    match context.get("payer") {
        None | Some(Value::Null) => {}
        Some(p) => {
            if p.as_str() != Some(r.payer) {
                return Err(PAYMENT_MISMATCH);
            }
        }
    }
    Ok(json!({ "ok": true }))
}

// ---------------------------------------------------------------- entry point

fn fail(code: Code) -> Value {
    json!({ "ok": false, "code": code })
}

fn answer(input: &[u8]) -> Value {
    // Tolerate a UTF-8 byte order mark, which some shells put in front of piped text.
    let input = input.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(input);
    let request: Value = match serde_json::from_slice(input) {
        Ok(v) => v,
        Err(_) => return fail(BAD_REQUEST),
    };
    let null = Value::Null;
    let context = request.get("context").unwrap_or(&null);
    match request.get("kind").and_then(Value::as_str) {
        Some("canonicalize") => match request.get("input") {
            Some(input) => {
                let text = canonical(input);
                let sha256 = sha256_hex(text.as_bytes());
                json!({ "canonical": text, "sha256": sha256 })
            }
            None => fail(BAD_REQUEST),
        },
        Some("verify") => {
            verify_verdict(request.get("verdict").unwrap_or(&null), context).unwrap_or_else(fail)
        }
        Some("verify-report") => {
            verify_report(request.get("report").unwrap_or(&null), context).unwrap_or_else(fail)
        }
        _ => fail(BAD_REQUEST),
    }
}

/// `--lines`: one request per line in, one answer per line out, in the same order.
/// Added after the first conformance run, for the random cross test; it changes how
/// requests arrive, not how they are answered.
fn lines() {
    use std::io::BufRead;
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().split(b'\n') {
        let Ok(line) = line else { break };
        if line.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let result = std::panic::catch_unwind(|| answer(&line)).unwrap_or_else(|_| fail(BAD_REQUEST));
        let _ = out.write_all(result.to_string().as_bytes());
        let _ = out.write_all(b"\n");
    }
    let _ = out.flush();
}

fn main() {
    if std::env::args().any(|a| a == "--lines") {
        return lines();
    }
    let mut input = Vec::new();
    let read_ok = std::io::stdin().lock().read_to_end(&mut input).is_ok();
    // Nothing above is meant to panic; if something does, the answer is still JSON.
    let result = if read_ok {
        std::panic::catch_unwind(|| answer(&input)).unwrap_or_else(|_| fail(BAD_REQUEST))
    } else {
        fail(BAD_REQUEST)
    };
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(result.to_string().as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

// ---------------------------------------------------------------- tests (inputs built from the spec only)

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn run(request: Value) -> Value {
        answer(request.to_string().as_bytes())
    }

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn public_key() -> String {
        STANDARD.encode(key().verifying_key().to_bytes())
    }

    fn sign(body: Value, prefix: &str) -> Value {
        let hash = sha256_hex(canonical(&body).as_bytes());
        let signature = STANDARD.encode(key().sign(format!("{prefix}\n{hash}").as_bytes()).to_bytes());
        json!({ "body": body, "hash": hash, "signature": signature })
    }

    fn body() -> Value {
        json!({
            "v": "kyp-verdict-0",
            "id": "AAAAAAAAAAAAAAAAAAAAAA",
            "issuedAt": "2026-12-19T10:00:00Z",
            "expiresAt": "2026-12-19T10:10:00Z",
            "decision": "allow",
            "level": 0,
            "checks": [{ "type": "policy.limits", "result": "pass" }],
            "evaluator": { "id": "https://evaluator.example", "alg": "ed25519", "key": public_key() },
            "payer": "stellar:pubnet:GPAYER",
            "payee": { "account": "stellar:pubnet:GPAYEE", "domain": "shop.example" },
            "amount": { "value": "12500000", "asset": "stellar:pubnet/asset:USDC", "decimals": 7 },
            "rail": { "protocol": "x402", "network": "stellar:pubnet" },
            "policyHash": "0".repeat(64)
        })
    }

    fn context() -> Value {
        json!({
            "now": "2026-12-19T10:05:00Z",
            "trustedKeys": [public_key()],
            "payment": {
                "payer": "stellar:pubnet:GPAYER",
                "payee": "stellar:pubnet:GPAYEE",
                "amount": { "value": "12500000", "asset": "stellar:pubnet/asset:USDC", "decimals": 7 },
                "rail": { "protocol": "x402", "network": "stellar:pubnet" }
            }
        })
    }

    fn code_of(verdict: Value, context: Value) -> String {
        let out = run(json!({ "kind": "verify", "verdict": verdict, "context": context }));
        match out["code"].as_str() {
            Some(c) => c.to_owned(),
            None => out.to_string(),
        }
    }

    fn with(mut v: Value, path: &[&str], value: Value) -> Value {
        let mut at = &mut v;
        for p in &path[..path.len() - 1] {
            at = &mut at[*p];
        }
        at[path[path.len() - 1]] = value;
        v
    }

    #[test]
    fn canonical_numbers_and_key_order() {
        let input: Value = serde_json::from_str(
            r#"{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001,1e21,1e-7,-0,1.0,9007199254740993],
                "string":"\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/","literals":[null,true,false]}"#,
        )
        .unwrap();
        assert_eq!(
            canonical(&input),
            r#"{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27,1e+21,1e-7,0,1,9007199254740992],"string":"€$\u000f\nA'B\"\\\\\"/"}"#
        );
        let keys: Value =
            serde_json::from_str(r#"{"\u20ac":1,"\r":2,"\ufb33":3,"1":4,"\ud83d\ude00":5,"\u0080":6,"\u00f6":7}"#)
                .unwrap();
        assert_eq!(canonical(&keys), "{\"\\r\":2,\"1\":4,\"\u{80}\":6,\"ö\":7,\"€\":1,\"😀\":5,\"\u{fb33}\":3}");
        let out = run(json!({ "kind": "canonicalize", "input": { "b": 1, "a": "x" } }));
        assert_eq!(out["canonical"], r#"{"a":"x","b":1}"#);
        assert_eq!(out["sha256"].as_str().unwrap().len(), 64);
    }

    #[test]
    fn verdict_steps_in_order() {
        let ok = run(json!({ "kind": "verify", "verdict": sign(body(), VERDICT_V), "context": context() }));
        assert_eq!(ok, json!({ "ok": true, "decision": "allow", "destination": "stellar:pubnet:GPAYEE" }));

        // Step 0.
        for junk in [json!(null), json!(1), json!("x"), json!([]), json!({}), json!({ "body": {} })] {
            assert_eq!(code_of(junk, context()), MALFORMED);
        }
        assert_eq!(code_of(sign(with(body(), &["extra"], json!(1)), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["payee", "x"], json!("y")), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["mandateRef"], json!(null)), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["level"], json!(1.5)), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["amount", "value"], json!(12500000)), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["issuedAt"], json!("2026-02-30T10:00:00Z")), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["issuedAt"], json!("2026-12-19T10:00:00+00:00")), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["expiresAt"], json!("2026-12-19T10:00:00Z")), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["id"], json!("short")), VERDICT_V), context()), MALFORMED);
        assert_eq!(code_of(sign(with(body(), &["checks"], json!([])), VERDICT_V), context()), MALFORMED);
        assert_eq!(
            code_of(sign(with(body(), &["checks"], json!([{ "type": "policy.limits", "result": "flag" }])), VERDICT_V), context()),
            MALFORMED
        );
        let escrow_without_account = with(with(body(), &["decision"], json!("hold")), &["hold"], json!({ "route": "escrow", "ref": "r" }));
        assert_eq!(code_of(sign(escrow_without_account, VERDICT_V), context()), MALFORMED);

        assert_eq!(code_of(sign(with(body(), &["level"], json!(1)), VERDICT_V), context()), INCONSISTENT);
        assert_eq!(code_of(sign(with(body(), &["offerHash"], json!("1".repeat(64))), VERDICT_V), context()), INCONSISTENT);
        assert_eq!(code_of(sign(with(body(), &["decision"], json!("hold")), VERDICT_V), context()), INCONSISTENT);
        assert_eq!(
            code_of(sign(with(body(), &["checks"], json!([{ "type": "policy.limits", "result": "fail", "code": "X" }])), VERDICT_V), context()),
            INCONSISTENT
        );

        // Step 1 before step 2 before step 3.
        let mut edited = sign(body(), VERDICT_V);
        edited["body"]["amount"]["value"] = json!("1");
        assert_eq!(code_of(edited, context()), HASH_MISMATCH);
        assert_eq!(code_of(sign(with(body(), &["v"], json!("kyp-verdict-1")), VERDICT_V), context()), UNSUPPORTED_VERSION);
        assert_eq!(code_of(sign(body(), VERDICT_V), with(context(), &["trustedKeys"], json!([]))), UNTRUSTED_EVALUATOR);
        assert_eq!(code_of(sign(body(), INCIDENTS_V), context()), BAD_SIGNATURE);
        assert_eq!(code_of(with(sign(body(), VERDICT_V), &["signature"], json!("!!")), context()), BAD_SIGNATURE);

        // Step 4, at the edges of the skew.
        let at = |now: &str| code_of(sign(body(), VERDICT_V), with(context(), &["now"], json!(now)));
        assert_eq!(at("2026-12-19T09:58:59Z"), NOT_YET_VALID);
        assert!(at("2026-12-19T09:59:00Z").contains("\"ok\":true"));
        assert!(at("2026-12-19T10:10:59.999Z").contains("\"ok\":true"));
        assert_eq!(at("2026-12-19T10:11:00Z"), EXPIRED);
        assert_eq!(at("2026-12-19T07:11:00-03:00"), EXPIRED);
        assert_eq!(at("yesterday"), BAD_REQUEST);

        // Step 5.
        let blocked = with(with(body(), &["decision"], json!("block")), &["checks"], json!([{ "type": "policy.limits", "result": "fail", "code": "X" }]));
        assert_eq!(code_of(sign(blocked, VERDICT_V), context()), BLOCKED);
        let human = with(with(body(), &["decision"], json!("hold")), &["hold"], json!({ "route": "human", "ref": "r" }));
        assert_eq!(code_of(sign(human, VERDICT_V), context()), HOLD_PENDING);

        // Step 6, with the escrow as the only destination of an escrow hold.
        let escrow = with(with(body(), &["decision"], json!("hold")), &["hold"], json!({ "route": "escrow", "ref": "r", "account": "stellar:pubnet:GESCROW" }));
        assert_eq!(code_of(sign(escrow.clone(), VERDICT_V), context()), PAYMENT_MISMATCH);
        let out = run(json!({ "kind": "verify", "verdict": sign(escrow, VERDICT_V),
            "context": with(context(), &["payment", "payee"], json!("stellar:pubnet:GESCROW")) }));
        assert_eq!(out, json!({ "ok": true, "decision": "hold", "destination": "stellar:pubnet:GESCROW" }));
        for (path, value) in [
            (vec!["payment", "payer"], json!("stellar:pubnet:GOTHER")),
            (vec!["payment", "amount", "value"], json!("12500001")),
            (vec!["payment", "amount", "decimals"], json!(6)),
            (vec!["payment", "amount", "asset"], json!("other")),
            (vec!["payment", "rail", "network"], json!("stellar:testnet")),
            (vec!["payment"], json!(null)),
        ] {
            assert_eq!(code_of(sign(body(), VERDICT_V), with(context(), &path, value)), PAYMENT_MISMATCH);
        }

        // Step 7.
        let offer = "{\"price\":\"1.25\"}";
        let bound = with(
            with(body(), &["offerHash"], json!(sha256_hex(offer.as_bytes()))),
            &["checks"],
            json!([{ "type": "policy.limits", "result": "pass" }, { "type": "offer.match", "result": "pass" }]),
        );
        assert!(code_of(sign(bound.clone(), VERDICT_V), with(context(), &["offer"], json!(offer))).contains("\"ok\":true"));
        assert!(code_of(sign(bound.clone(), VERDICT_V), context()).contains("\"ok\":true"));
        assert_eq!(code_of(sign(bound, VERDICT_V), with(context(), &["offer"], json!("other"))), OFFER_MISMATCH);
        assert_eq!(code_of(sign(body(), VERDICT_V), with(context(), &["offer"], json!(offer))), OFFER_MISMATCH);

        // Steps 8 and 9.
        assert_eq!(code_of(sign(body(), VERDICT_V), with(context(), &["minLevel"], json!(1))), LEVEL_TOO_LOW);
        assert_eq!(
            code_of(sign(body(), VERDICT_V), with(context(), &["settledIds"], json!(["AAAAAAAAAAAAAAAAAAAAAA"]))),
            REPLAYED
        );
    }

    #[test]
    fn report_steps_in_order() {
        let report = || {
            json!({
                "v": "kyp-incidents-0",
                "evaluator": { "id": "https://evaluator.example", "alg": "ed25519", "key": public_key() },
                "issuedAt": "2026-12-26T15:00:00Z",
                "payer": "stellar:pubnet:GPAYER",
                "posture": { "state": "watch", "count": 2 },
                "rule": { "watchAfter": 2, "stopAfter": 4, "windowMinutes": 60 },
                "incidents": [
                    { "id": "inc-1", "at": "2026-12-26T14:10:00Z", "code": "ABOVE_PAYMENT_CAP", "kind": "stopped",
                      "counts": true, "payee": "a", "asset": "b", "amount": "80000000", "verdict": "a".repeat(64) },
                    { "id": "inc-2", "at": "2026-12-26T14:20:00Z", "code": "ABOVE_PAYMENT_CAP", "kind": "stopped", "counts": true }
                ]
            })
        };
        let ctx = || json!({ "now": "2026-12-26T15:10:00Z", "trustedKeys": [public_key()] });
        let code = |r: Value, c: Value| {
            let out = run(json!({ "kind": "verify-report", "report": r, "context": c }));
            out["code"].as_str().map(str::to_owned).unwrap_or_else(|| out.to_string())
        };
        assert_eq!(code(sign(report(), INCIDENTS_V), ctx()), r#"{"ok":true}"#);
        assert_eq!(code(json!({}), ctx()), MALFORMED);
        assert_eq!(code(sign(with(report(), &["note"], json!("free text")), INCIDENTS_V), ctx()), MALFORMED);
        assert_eq!(code(sign(with(report(), &["v"], json!("kyp-incidents-1")), INCIDENTS_V), ctx()), UNSUPPORTED_VERSION);
        for (path, value) in [
            (vec!["posture", "count"], json!(3)),
            (vec!["posture", "state"], json!("normal")),
            (vec!["posture", "state"], json!("stopped")),
            (vec!["posture", "stoppedAt"], json!("2026-12-26T14:20:00Z")),
            (vec!["issuedAt"], json!("2026-12-26T14:15:00Z")),
            (vec!["posture", "count"], json!(1)),
        ] {
            assert_eq!(code(sign(with(report(), &path, value), INCIDENTS_V), ctx()), INCONSISTENT);
        }
        let mut edited = sign(report(), INCIDENTS_V);
        edited["body"]["payer"] = json!("stellar:pubnet:GOTHER");
        assert_eq!(code(edited, ctx()), HASH_MISMATCH);
        assert_eq!(code(sign(report(), INCIDENTS_V), with(ctx(), &["trustedKeys"], json!([]))), UNTRUSTED_EVALUATOR);
        assert_eq!(code(sign(report(), VERDICT_V), ctx()), BAD_SIGNATURE);
        assert_eq!(code(sign(report(), INCIDENTS_V), with(ctx(), &["now"], json!("2026-12-26T14:58:59Z"))), NOT_YET_VALID);
        assert_eq!(code(sign(report(), INCIDENTS_V), with(ctx(), &["maxAgeSeconds"], json!(599))), EXPIRED);
        assert_eq!(code(sign(report(), INCIDENTS_V), with(ctx(), &["maxAgeSeconds"], json!(600))), r#"{"ok":true}"#);
        assert_eq!(code(sign(report(), INCIDENTS_V), with(ctx(), &["payer"], json!("stellar:pubnet:GOTHER"))), PAYMENT_MISMATCH);
    }

    #[test]
    fn unreadable_requests_still_answer() {
        for raw in ["", "not json", "{\"kind\":\"verify\"", "[]", "{\"kind\":\"nope\"}", "\u{feff}{\"kind\":1}"] {
            assert_eq!(answer(raw.as_bytes()), json!({ "ok": false, "code": BAD_REQUEST }));
        }
        assert_eq!(answer(&[0xff, 0xfe, 0x00]), json!({ "ok": false, "code": BAD_REQUEST }));
        assert_eq!(answer(b"{\"kind\":\"verify\"}"), json!({ "ok": false, "code": MALFORMED }));
        assert_eq!(answer(b"{\"kind\":\"verify-report\",\"report\":[1,2]}"), json!({ "ok": false, "code": MALFORMED }));
    }
}

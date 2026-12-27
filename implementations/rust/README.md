# kyp-verify-rs

An independent KYP v0 verifier in Rust, written from `spec/kyp-v0.md` and `spec/schema/*.json`
only, without sight of the other implementations or of the conformance vectors.

```
cargo build --release
echo '{"kind":"canonicalize","input":{"b":1,"a":[true,"x"]}}' | target/release/kyp-verify-rs
```

It reads one JSON request on stdin and writes one JSON answer on stdout (section 6.1 of the
specification), then exits 0:

- `canonicalize`: RFC 8785 text of `input` and its SHA-256.
- `verify`: section 6, steps 0 to 9, for a verdict.
- `verify-report`: section 8.1, steps 1 to 9, for an incident report.

A request that cannot be read (not JSON, unknown `kind`, a `now` that is not a time) answers
`{ "ok": false, "code": "KYP_BAD_REQUEST" }`. That code is this program's own, not the
specification's.

**How it did.** Run against the 57 conformance vectors for the first time after it was written:
57 of 57, with no change (59 of 59 today, after two vectors were added). It was written by an AI agent of the same team, so it is not an outside
review. [NOTES.md](NOTES.md) lists the 38 places where the specification left a choice.

Cryptography comes from `ed25519-dalek`, `sha2` and `base64`; number formatting for RFC 8785
from `ryu-js`. Status: unaudited, experimental.

# KYP verifier in Python

[Español](https://github.com/NovaCorpAI/kyp-protocol/blob/main/implementations/python/README.es.md)

A second implementation of the verifier of `spec/kyp-v0.md`, in one file. It exists to answer one
question: can the specification be implemented from its text alone?

## How it was written

An AI model wrote `kyp_verify.py` on 2026-12-19 with access to two files only: the specification
and its JSON Schema. It did not see the TypeScript verifier in `packages/kyp`, the conformance
vectors or their expected results.

- On its first run it passed 32 of the 33 vectors that existed that day.
- A comparison on 60 more signed cases found nine where the two implementations gave different
  answers. Each one was a place where the specification was silent or said something the
  reference did not do: the exact moment a verdict expires, whether a block is reported before or
  after the payment is compared, which code a verdict with no validity window gets, and a date
  that does not exist (30 February), which the reference accepted.
- The specification was amended (sections 4.1, 4.3, 4.4, 4.8 and 6), the reference stopped
  accepting impossible dates, six vectors were added, and this file was updated to the amended
  text by the maintainer. Both implementations now pass the verdict vectors and agree on the 60 cases.
- On 2026-12-27 a third verifier, in Rust, was compared with both on targeted cases and on
  200,000 random ones. Where the three differed the specification was made to say one thing and
  this file was changed to match it, by the maintainer: base64 must be canonical, a key is
  trusted by its text and never by its decoded bytes, the amount of the payment presented is
  compared as written, and text with half of a surrogate pair is malformed. It passes the 149
  verdict vectors and the 56 report vectors. These changes are version 0.0.4 of this package;
  0.0.3, the version before them, accepts what the list above names.

This is evidence that the text can be implemented, not a review by a third party. Nobody outside
the project has reviewed the specification.

## Run it

Python 3.10 or newer and the `cryptography` package, which does the Ed25519 verification.

```bash
pnpm conformance:python
```

The command reads one JSON request on stdin and writes one JSON answer on stdout. Section 6.1 of
the specification states both request kinds.

## Use it from Python

```bash
pip install kyp-verify
```

It is on PyPI since 2026-12-24. From a clone it also installs with
`pip install ./implementations/python`, which is how CI installs and runs it on every push.

```python
from datetime import datetime, timezone
import kyp_verify

answer = kyp_verify.verify(verdict, {
    "trustedKeys": [EVALUATOR_PUBLIC_KEY],                 # trust comes from your list only
    "now": datetime.now(timezone.utc).isoformat(),          # required: with no clock it refuses
    "payment": {"payer": payer, "payee": payee, "amount": amount, "rail": rail},
})
if not answer["ok"]:
    raise RuntimeError(answer["code"])                     # anything not ok is a block
```

`verify(verdict, context)` returns `{"ok": True, "decision", "destination"}` or
`{"ok": False, "code": "KYP_..."}` and never raises on a bad verdict. The same call is the
`kyp-verify` command, which reads the request on stdin. It verifies only: issuing verdicts is in
the TypeScript package. The API can change while the specification is a v0 draft.

### Incident reports

From 0.0.3 it also reads the incident report of section 8.1 (`kyp-incidents-0`): what an
evaluator recorded about one payer, and how it treats that payer.

```python
answer = kyp_verify.verify_report(report, {
    "trustedKeys": [EVALUATOR_PUBLIC_KEY],
    "now": datetime.now(timezone.utc).isoformat(),
    "payer": payer,             # optional: the account the report must be about
    "maxAgeSeconds": 3600,      # optional: refuse an older report
})
if answer["ok"] and report["body"]["posture"]["state"] == "normal":
    ...                         # serve the agent
```

It passes the 56 report vectors and is compared with the TypeScript verifier on random reports
in the same cross test. Unlike the verdict verifier, this part was written by the author of the
reference after the section existed: it is a second implementation, not an independent reading
of the specification.

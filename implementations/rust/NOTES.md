# What the specification left open

This verifier was written on 2026-12-26 by an AI coding agent that was given
`spec/kyp-v0.md` and the two JSON Schemas of `spec/schema/`, and nothing else: not the
TypeScript reference, not the Python verifier, not the conformance vectors. The agent belongs
to the same team as the rest of this repository, so this is not an outside review. What it
tests is narrower and still useful: whether the document, read alone, is enough to build a
verifier that agrees with the others.

**Result.** The 57 conformance vectors were run against it afterwards, for the first time, by
someone else. 57 of 57 passed, with no change to the code. The random cross test
(`pnpm cross:python`) was not run against it: it needs a mode that reads one request per line,
which this program does not have.

Two vectors were added after that run (`wrong-asset` and `wrong-rail-protocol`, found missing by
mutation testing of the reference verifier). It passes them too: 59 of 59, still unchanged.

Passing the vectors did not close the questions below. Each one was a place where the agent
had to choose, and where another implementer could choose differently and still read the
document honestly. On the day this file was written none of them was covered by a vector, which
was itself a finding.

## What became of the list (2026-12-27)

The list below is kept as the agent wrote it. The day after, the maintainer and an AI agent of
the same team, this time with sight of all three implementations, did four things with it.

1. **Put every point to the three verifiers.** 147 signed probes, one or more per point, sent
   to the TypeScript reference, the Python verifier and this program. They agreed on 137 and
   differed on 10.
2. **Decided each difference in the specification**, and the points where the three already
   agreed were written into it too, so that agreement no longer rests on luck. Sections 4.1 to
   4.7, 6, 6.1 and 8.1 of `spec/kyp-v0.md` carry the text.
3. **Changed the implementations to follow the text.** This program changed in five places,
   which is the first time its code was touched after the first conformance run:
   - an empty `v` is `KYP_MALFORMED`, not an unknown version;
   - year `0000` is refused (point 12);
   - the amount of the payment presented is compared as written: leading zeros are no longer
     trimmed (point 25);
   - a report whose `stopAfter` is below `watchAfter`, or whose `stoppedAt` is later than
     `issuedAt`, is `KYP_INCONSISTENT`;
   - a request that cannot be read is answered `KYP_MALFORMED`; this program's own
     `KYP_BAD_REQUEST` is gone (point 1).

   A `--lines` mode was also added so the random cross test can drive it. It changes how
   requests arrive, not how they are answered. The reference changed too (timestamps compared
   to the nanosecond instead of the millisecond, canonical base64, no exception on an unreadable
   presented amount, text with half of a surrogate pair refused), and so did the Python verifier
   (canonical base64, trust by text instead of by decoded bytes, the presented amount as
   written, the same rule for text). On two of the ten differences this program had been right
   and the reference wrong: the nanosecond, and base64 that must be canonical.
4. **Fixed the answers as vectors.** `packages/kyp/scripts/edge-vectors.ts` holds 146 new cases.
   The three verifiers pass all 205 vectors, and the reference was compared with each of the
   other two on 200,000 random verdicts and reports with no disagreement. CI now runs that
   comparison against this program on every push (`pnpm cross:rust`).

Two points cannot be a vector and are stated in prose only: a member name written twice in one
JSON object (4.4), and faults in the relying party's own input (6).

## The request, outside the verdict

1. **A request that cannot be read** (not JSON, unknown `kind`, a `now` that is not a time) has
   no code in the specification. This program answers `KYP_BAD_REQUEST`, a code of its own.
2. **A context with parts missing.** Each part is read at the step that needs it, so a fault in
   the verdict at an earlier step wins. Missing `trustedKeys` counts as an empty list.
3. **The format of `now`** is called RFC 3339, while verdict timestamps are a strict subset.
   Read leniently here.
4. **Canonicalizing `null` and numbers outside the safe range** outside a verdict is declared
   unspecified (4.4). RFC 8785 is applied in full here.
5. **Duplicate object keys** are not mentioned. The JSON library keeps the last one.
6. **Input the JSON parser itself rejects** (lone surrogates, very deep nesting, numbers beyond
   a double) answers `KYP_BAD_REQUEST`; for a verdict the specification might want
   `KYP_MALFORMED`.

## Step 0: malformed and inconsistent

7. **A `hash` that is not 64 lowercase hex characters**: `KYP_MALFORMED`, from the schema. The
   prose does not say whether it is that or `KYP_HASH_MISMATCH`.
8. **An empty `signature`**: `KYP_MALFORMED`, from the schema; the prose could be read as
   `KYP_BAD_SIGNATURE`.
9. **An unknown `v` on a body that is not shaped like v0.** The body is validated by the v0
   rules whatever `v` says, so an unknown `v` with an extra field is `KYP_MALFORMED`, and with
   a wrong hash it is `KYP_HASH_MISMATCH`.
10. **Integers written as `1.0` or `1e0`** are accepted as 1 for `level`, `decimals` and the
    report's counts. A library that separates integers from floats would refuse them.
11. **The range of `decimals`**: the prose says "small integers"; the schema's 0 to 38 is used.
12. **Timestamps.** "A date that exists" covers the date; hours, minutes and seconds out of
    range, and the leap second, are also refused here.
13. **An `alg` other than `ed25519`**, the reserved `es256` included, is `KYP_MALFORMED`.
14. **Rules that exist only in the schema** are enforced as `KYP_MALFORMED`: the 64 hex
    characters of `policyHash`, `offerHash`, `supersedes` and `binding.payloadHash`; the exact
    shape of `binding`; non-empty strings; no leading zeros in `amount.value`.
15. **Account formats.** CAIP-10, CAIP-19 and `iso4217:` are named with no grammar. Only a
    non-empty string is required.
16. **`hold.account` on a hold for a person** is allowed and ignored.
17. **A `code` on a check that passed** is allowed; an unknown check `type` is ignored.
18. **Level rules** are read as presence: a `payee.verify` that failed still satisfies level 1
    on a block or a hold.
19. **A `flag` on an `allow`** is accepted; only a `fail` contradicts it.
20. **`supersedes`** is accepted on any decision and checked against nothing.

## Steps 1 to 9

21. **Trust** compares `evaluator.key` with the trusted list as text, not as decoded bytes.
22. **Base64** is decoded strictly: padding required, no stray bits, no whitespace.
23. **Ed25519 edge cases** (small-order keys, cofactor) are left to the library's plain
    verification.
24. **Step 4** is clear as written.
25. **The presented payment's `amount.value`**: a string of digits, compared as an integer, so
    leading zeros are ignored. A JSON number is a mismatch.
26. **The offer's bytes**: the UTF-8 bytes of the string given. An absent offer skips the step
    even when the verdict carries `offerHash`.
27. **`minLevel`** absent means 0; 3 gives `KYP_LEVEL_TOO_LOW`.
28. **Replay** is defined by evaluator key and `id`, and the test request passes ids only.
    Matched on `id`.
29. **`destination`** in the answer is `hold.account` under an escrow hold and `payee.account`
    under an allow. Step 6 implies it; nothing states it.

## The incident report (8.1)

30. **Three rules are in both the schema and step 3** (`stoppedAt` exactly when stopped, no
    posture without a rule, no dismissed incident that counts). The prose's `KYP_INCONSISTENT`
    is followed; an implementation that validates by schema first would say `KYP_MALFORMED`.
31. **A wrong `v` on a report** gives `KYP_UNSUPPORTED_VERSION`; a verdict handed in as a
    report gives `KYP_MALFORMED`.
32. **"Oldest first"** allows equal times. "None later than `issuedAt`" has no skew.
33. **`posture.count` "not above the incidents that count"** is compared with all incidents
    that count, not only those inside the window.
34. **Thresholds.** Enforced as written: `watch` needs `count >= watchAfter`, and `normal`
    with a rule needs `count < watchAfter`. Not enforced, because not written: `stopped` needing
    `count >= stopAfter`, `stopAfter` above `watchAfter`, `stoppedAt` not after `issuedAt`.
35. **Maximum age** is exceeded when `now - issuedAt > maxAgeSeconds`, with no skew.
36. **The payer asked for** is compared as text; absent, the step is skipped.
37. **Incident fields given only by the schema**: the pattern of `code`, the two values of
    `label`, the minimums of the rule's numbers.
38. **A missing `incidents` list** is refused, per the schema; the prose does not say whether
    an empty list may be left out.

## One finding that is not about the specification

`serde_json` with its default features reads some doubles one unit in the last place off, which
breaks RFC 8785: the RFC's own sample `333333333.33333329` came out as `333333333.33333325`.
The `float_roundtrip` feature fixes it. Any implementer in Rust will meet this.

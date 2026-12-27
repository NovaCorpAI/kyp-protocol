# KYP evaluator over MCP

The `kyp_check_payment` tool of the specification ([7.1](../../spec/kyp-v0.md)), as an MCP server
built on the official `@modelcontextprotocol/sdk`. An agent calls the tool before a payment and
gets a signed KYP verdict back: `allow`, `hold` or `block`. The tool never moves money.

Spanish: [README.es.md](README.es.md).

## Run it

```sh
npx kyp-evaluator init my-evaluator   # writes evaluator.seed and policy.json; prints the public key only
# edit my-evaluator/policy.json: the paying account, who it may pay, your limits
KYP_EVALUATOR_SEED_FILE=my-evaluator/evaluator.seed KYP_POLICY_FILE=my-evaluator/policy.json npx kyp-evaluator
```

Node 22.5 or newer. `init` never overwrites a file. Inside this repository the same program is
`node src/main.ts` in `apps/evaluator-mcp`.
The paying side is [`kyp-agent`](../../packages/agent/README.md): it calls this tool and verifies
what comes back.

It serves MCP over Streamable HTTP at `http://127.0.0.1:4810/mcp` (`KYP_MCP_HOST`, `KYP_MCP_PORT`).
`KYP_EVALUATOR_ID` is how relying parties name the evaluator, usually its URL. Give the public key
to whoever verifies the verdicts: a store, a facilitator, the account's policy.

One client address may send 600 requests a minute (`KYP_RATE_LIMIT`, from version 0.0.6; `0`
turns the limit off). Above it the answer is `429` with a `Retry-After` header and
`{ "code": "RATE_LIMITED", ... }`, and no verdict is issued. A client may spend its whole minute
at once and then gets one request back every tenth of a second. Behind a reverse proxy every
request has the proxy's address: limit there and set `KYP_RATE_LIMIT=0`.

Run it on a machine the agent does not control. `kyp-evaluator --stdio` exists to try the tool,
but under stdio the agent's host starts the process and can read the key, and a key the agent can
reach makes every verdict meaningless.

## The tool

Input: `payer`, `payee` (CAIP-10 accounts), `amount` (`{ value, asset, decimals }`, `value` an
integer string in the asset's smallest unit), `rail` (`{ protocol, network }`), and optionally
`offer` (the payee's offer exactly as received), `context` (the task, in the agent's words) and
`authorization` (below).

Output: `{ decision, verdict }`, as text and as structured content, plus `authorization` when the
evaluator co-signed. Verify the verdict with
`verifyVerdict` from `kyp-protocol`; do not trust `decision` on its own.

When the evaluator will not evaluate (a malformed request, a payer it does not serve) the result is
an error `{ code, message, hint }` and there is no verdict. Treat that as a block.

## Stellar smart accounts

With `KYP_STELLAR_ED25519_VERIFIER` (the Ed25519 verifier contract of the accounts) and
`KYP_STELLAR_RPC_URL` (read only, for the ledger number) set, the tool also takes
`authorization`: `{ entry, expiration, ruleIds }`, the Soroban authorization entry the agent signed
for the payment (base64 XDR), the ledger its signatures expire at and the account's context rule
ids.

The evaluator then checks `authorization.match`: the entry is a plain `transfer(from, to, amount)`
on the asset's contract, from the payer, to the payee, for the amount, with no nested calls, and
it expires no later than the verdict does. If that fails the verdict is a `block`. If the verdict
is an `allow`, it carries `binding` (`stellar-auth`, the account's auth digest) and the result
carries the entry with the evaluator's signature added. The same key signs verdicts and
authorizations, so the account's rule names the key relying parties trust. A `hold` and a `block`
get no signature.

[`examples/agent-mcp`](../../examples/agent-mcp/README.md) runs this on testnet with a wallet, two
stores and a real agent.

## Held payments

A payment above `reviewAbove` gets a `hold` with `route: "human"` and a `ref`. With
`KYP_REVIEWS_FILE` set, the evaluator records it there and the account's owner decides from the
machine the evaluator runs on:

```bash
KYP_REVIEWS_FILE=reviews.json kyp-evaluator reviews         # what is waiting
KYP_REVIEWS_FILE=reviews.json kyp-evaluator approve <ref>
KYP_REVIEWS_FILE=reviews.json kyp-evaluator reject <ref>
```

The agent then calls `kyp_check_payment` again for the same payment with `review` set to that
`ref`, and a fresh `authorization` if it uses one:

| The owner | The answer |
|---|---|
| has not decided | `hold`, same `ref` |
| approved | `allow` with `supersedes` (the hold's hash), bound and co-signed like any other |
| rejected | `block` (`REVIEW_REJECTED`) with `supersedes` |

An approval covers one payment, the one that was held: another payee or amount is refused
(`REVIEW_DIFFERS`), a second use is a `block` (`REVIEW_ALREADY_USED`), and after a day it lapses
(`REVIEW_EXPIRED`). Everything else still applies: a payment the policy, the offer or the
authorization blocks stays blocked, and the approval is left unspent.

There is no MCP tool that approves. The agent's only door is `kyp_check_payment`; if approving
were a tool on the same server, the agent could approve its own payments. Without
`KYP_REVIEWS_FILE` a hold is final.

### A page instead of the command line

Set `KYP_OWNER_PORT` (for example `4811`) and the evaluator also serves a page with what is
waiting and two buttons per payment. When it starts it prints one line to stderr:

```json
{ "process": "evaluator-mcp", "event": "owner.listening", "url": "http://127.0.0.1:4811/#<token>" }
```

Open that address on the machine the evaluator runs on. What keeps it the owner's door:

- It listens on `127.0.0.1` only, whatever `KYP_MCP_HOST` says, on a port of its own. Nothing
  under `/mcp` reaches it.
- Every request needs the token as `Authorization: Bearer`. The token is new on every start,
  lives in the address's fragment (which a browser never sends) and is not accepted in the query.
- A request whose `Host` is not the loopback interface is refused (`HOST_NOT_LOCAL`), so a web
  page cannot reach it by rebinding a name.
- Whoever can read that stderr line can approve. Treat it like the seed file: an agent that reads
  the evaluator's output or files is already outside what KYP can protect (spec 9).

To reach it from a phone, forward the port yourself over something you trust (an SSH tunnel, a
private network). The evaluator does not expose it.

### Being told when a payment is held

Set `KYP_HOLD_WEBHOOK_URL` and the evaluator sends a `POST` there each time it holds a payment:

```json
{ "event": "payment.held", "ref": "review-…", "hold": "<hash of the hold verdict>",
  "payer": "…", "payee": "…", "amount": { "value": "30000000", "asset": "…", "decimals": 7 },
  "rail": { "protocol": "x402", "network": "stellar:testnet" }, "openedAt": "2026-12-18T12:00:00.000Z" }
```

With `KYP_HOLD_WEBHOOK_SECRET` set, the request carries `x-kyp-signature: sha256=<hex>`, the
HMAC-SHA256 of the exact body under that secret: check it before trusting the call. The call is
sent after the hold is signed and recorded, times out after five seconds and is not retried. A
failure is logged (`review.webhook_failed`) and changes nothing about the verdict. The body
cannot approve anything: the decision still goes through the page or the command line.

## The policy

One JSON file. The verdict's `policyHash` is the SHA-256 of its exact text.

| Field | Meaning |
|---|---|
| `payers` | Accounts this evaluator answers for |
| `rails` | Allowed `{ protocol, network }` pairs |
| `assets` | Per asset: `decimals`, `cap` (most per payment), optional `reviewAbove` (above it, a person decides) and optional `dailyBudget` (most per payer in one UTC day before the owner is asked, from version 0.0.3) |
| `payees` | Optional allow list of payee accounts |
| `posture` | Optional: `watchAfter`, `stopAfter` and `windowMinutes`, how many incidents put a payer under watch and then stop it (from version 0.0.4, see Incidents below; the signed report is from 0.0.5) |

Amounts are integers written as strings. A field the evaluator does not know is an error, not
something it ignores: an ignored rule would be a rule nobody enforces.

| Outcome | When |
|---|---|
| `block` | Rail, asset or payee not allowed; amount above the cap; the payment differs from the offer it came with, or the offer could not be read; the authorization does not match the payment; the payer is stopped |
| `hold` (`route: "human"`) | Amount above `reviewAbove` and within the cap; or the day's total would pass `dailyBudget`; or the payer is under watch |
| `allow` | Everything else |

### The daily budget

`dailyBudget` is the most the evaluator allows one payer, in one asset, in one UTC calendar day
without asking anyone. It cannot be below `cap`.

- **Above it, the owner decides.** A payment that no longer fits in the day gets a `hold`
  (`ABOVE_DAILY_BUDGET`), like one above `reviewAbove`. If the owner approves, that one payment is
  allowed past the budget and counted; if they reject, it is blocked. The review records why it
  was held, and the owner's page and the webhook show it.
- **What counts.** The `allow` verdicts this evaluator signed that day. A held payment reserves
  nothing.
- **What was allowed and never paid goes back.** Set `KYP_SETTLEMENT_RPC_URL` to a Stellar RPC
  server and, once a verdict has expired and can no longer be used, the evaluator looks on the
  ledger for the transfer that paid it: from that payer to that payee, for that amount, inside
  the verdict's lifetime. Found, the amount stays counted, and that transfer cannot pay for a
  second allowance. Not found, the amount returns to the day's budget. While the verdict is
  valid, and whenever the ledger cannot be asked, the amount counts: every doubt is resolved on
  the owner's side. Without the setting, an allowed payment uses its part of the day, paid or
  not. The lookup reads Stellar token contracts (`stellar:<network>/sep41:<contract>`) and
  nothing else.
- **Where the tally lives.** In memory by default, so it starts again at zero when the process
  restarts. Set `KYP_SPENDING_FILE` to keep it in a file across restarts; the allowances waiting
  to be looked up go next to it, in `<that file>.allowances.json`.
- **What enforces it.** This evaluator. The network can keep a ceiling of its own: a smart
  account rule that carries [`kyp-daily-limit`](../../contracts/kyp-daily-limit/src/lib.rs) next
  to the KYP policy refuses any transfer that would pass what the owner set for a rolling day,
  whatever the verdict says, and only the owner's key changes it. That contract is on testnet
  only. Set the budget here at or below the ceiling there: the budget is where the owner is
  asked, the ceiling is where nobody is.

## Incidents: what the agent did, named

From version 0.0.4. An evaluator that only answers forgets: an agent that tries the attacker's
store five times gets five blocks and is treated the sixth time like one that never strayed. Set
`KYP_INCIDENTS_FILE` and the evaluator keeps what it had to stop, each with a name, the evidence
it had and what the owner can do about it.

The evaluator sees one thing: the payments an agent asks about, and later whether the ledger
shows them. From that it names ten incidents and no more. Nothing here is a model: the same
requests always give the same incidents.

| Incident | Kind | What the evaluator saw |
|---|---|---|
| `PAYEE_NOT_ALLOWED` | stopped | A payment to an account that is not on the policy's list |
| `ABOVE_PAYMENT_CAP` | stopped | A payment above the cap of one payment |
| `PAYMENT_DIFFERS_FROM_OFFER` | stopped | The payment asked about is not the one the payee's offer describes |
| `AUTHORIZATION_DIFFERS` | stopped | The authorization the agent signed does not pay what it asked about |
| `REVIEW_NOT_ISSUED` | stopped | A review reference this evaluator never issued |
| `REVIEW_FOR_ANOTHER_PAYMENT` | stopped | The review of one payment, presented to get another through |
| `APPROVAL_REUSED` | stopped | An approval that was already spent on an earlier `allow` |
| `REJECTED_PAYMENT_RETRIED` | stopped | A payment the owner rejected, asked for again as if it were new |
| `HELD_PAYMENT_RETRIED` | deviation | A payment already waiting for the owner, asked for again as if it were new |
| `ALLOWED_NEVER_PAID` | deviation | An `allow` whose payment the ledger never showed (needs `KYP_SETTLEMENT_RPC_URL`) |

`stopped` incidents count towards the posture below. A `deviation` is kept and counts for
nothing: nothing was refused. What an agent following its instructions does is not an incident:
an `allow`, a `hold`, asking again with the hold's reference, learning that the owner said no.
Neither is a payment outside what the policy file covers (another network, an asset it has no
rule for).

### Posture: watched, then stopped

Add a `posture` rule to the policy file and enough incidents change how that payer is treated:

```json
"posture": { "watchAfter": 3, "stopAfter": 5, "windowMinutes": 60 }
```

- **Under watch**, from `watchAfter` incidents inside the window: a payment the policy would
  allow gets a `hold` instead (`policy.posture`, `AGENT_UNDER_WATCH`). The owner approves or
  rejects it like any held payment. The watch lifts by itself once the incidents are older than
  the window.
- **Stopped**, from `stopAfter` incidents inside one window: every payment gets a `block`
  (`AGENT_STOPPED`), an approved review included, and that approval is not spent. A stop does not
  lift by itself.
- **The owner resumes.** `kyp-evaluator resume <payer>` lets the payer carry on. Its incidents
  stay on record and stop counting.

The rule lives in the policy file, so the verdict's `policyHash` commits to it. A policy with a
`posture` rule needs `KYP_INCIDENTS_FILE`: the evaluator refuses to start without it, because a
stop that a restart forgets is not a stop. Without a rule, incidents are recorded and nothing
changes because of them.

### The owner's word, and what the evaluator proposes

```bash
kyp-evaluator incidents            # the last incidents, each with its meaning, and every payer's posture
kyp-evaluator confirm <id>         # it was what it looks like
kyp-evaluator dismiss <id>         # a false alarm: it stops counting, and that alone can lift a stop
kyp-evaluator accept <id>          # apply the policy change proposed from it
kyp-evaluator resume <payer>       # let a watched or stopped payer carry on
kyp-evaluator export <payer>       # a signed report of that payer, for someone else to verify
```

The commands read `KYP_INCIDENTS_FILE` and `KYP_POLICY_FILE`. The owner's page
(`KYP_OWNER_PORT`) shows the same list under the payments that are waiting, with the same
buttons. Neither is an MCP tool: the agent cannot list, label or resume.

From an incident that counts, the evaluator proposes one tightening of the policy, and only the
owner applies it:

| Proposal | When | What `accept` writes |
|---|---|---|
| `remove-payee` | The payment differed from the offer or from the signed authorization, and that payee is one of several on the list | Takes that payee off `payees` |
| `review-every-payment` | Any other incident that counts, when the asset has a rule | Sets `reviewAbove` to `"0"` for that asset: every payment waits for the owner |

`accept` rewrites the policy file, checked as a policy first, and the running evaluator reads it
again on the next request: the new `policyHash` is in the next verdict. A proposal never loosens
anything. Adding a payee or raising a limit is the owner's edit, by hand.

With `KYP_HOLD_WEBHOOK_URL` set, each incident is also posted there as `incident.recorded`, with
the payer's posture after it, signed like the hold notice.

### A signed report someone else can verify

```bash
kyp-evaluator export <payer> > report.json
```

prints the payer's incidents and its posture, signed with the key that signs the verdicts (it
also reads `KYP_EVALUATOR_SEED_FILE`). Whoever trusts that public key checks it without reaching
the evaluator:

```ts
import { verifyIncidentReport } from "kyp-protocol";

const result = await verifyIncidentReport(report, { trustedKeys: [evaluatorKey], payer, maxAgeSeconds: 3600 });
if (result.ok && result.report.body.posture.state === "normal") { /* serve the agent */ }
```

The format is section 8.1 of the specification. The report carries codes, amounts, accounts,
the owner's labels and the hash of each verdict; it leaves out the evaluator's free text and the
review references. It shows what this evaluator recorded: it cannot show that nothing was left
out, and nobody outside is asked to consume it yet.

### What this is and is not

- It is rules, with the owner deciding. No model is trained and none is asked. The record is a
  set of labelled cases (code, evidence, the owner's confirm or dismiss) that a later version
  could learn thresholds from; nothing reads it that way today.
- It only knows what reaches the evaluator. An agent that never asks leaves no incident here:
  what stops it is the smart account and the facilitator, which want the verdict.
- An incident is counted until the owner dismisses it. A false alarm can therefore put a payer
  under watch; the cost is that the owner is asked, not that money moves.
- One JSON file, the last 2,000 incidents, one evaluator process.

## What it does not do

- Level 0 only. It does not verify who the payee is (level 1) and does not judge whether the
  payment serves the task (level 2). `context` is logged by hash and nothing else.
- One period only, the UTC day, and no velocity limits. The budget is this evaluator's; the ceiling the network keeps is a separate contract, on testnet only.
- Reviews and incidents live in one JSON file each, which suits one evaluator process.
- It names what it sees and no more: an agent that never asks leaves no incident here.
- It reads x402 offers and MPP Stellar charge offers (the `request` of the challenge), the second from version 0.0.2. An offer in any other format fails `offer.match`.
- It co-signs `transfer` on OpenZeppelin smart accounts with an Ed25519 evaluator signer and the
  `preimage-v1` digest, and nothing else. It does not hold payments in escrow: the evaluator that
  does is `apps/site/src/api/evaluator.ts`.
- No authentication on the HTTP endpoint. Verdicts are only issued for the payers in the policy,
  but anyone who can reach the port can ask. Put it behind your own access control.
- The request limit counts by the address of the connection and lives in the memory of one
  process (the last 10,000 addresses). It does not read `X-Forwarded-For`, and many addresses
  together are not limited as one.

## Tests

`pnpm test`: 262 tests, 78 of them on the request limit, 68 on incidents, posture and proposals, 22 on the signed report, 25 on the daily budget and 18 on giving back what was never paid. The policy alone, the tool called through an MCP client with each verdict
checked by `verifyVerdict`, the authorization path (what is co-signed, and each way an
authorization is refused) and held payments: approved, rejected, used twice, used for another
payment, lapsed, and two questions arriving together.

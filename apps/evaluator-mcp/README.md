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

Amounts are integers written as strings. A field the evaluator does not know is an error, not
something it ignores: an ignored rule would be a rule nobody enforces.

| Outcome | When |
|---|---|
| `block` | Rail, asset or payee not allowed; amount above the cap; the payment differs from the offer it came with, or the offer could not be read; the authorization does not match the payment |
| `hold` (`route: "human"`) | Amount above `reviewAbove` and within the cap; or the day's total would pass `dailyBudget` |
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

## What it does not do

- Level 0 only. It does not verify who the payee is (level 1) and does not judge whether the
  payment serves the task (level 2). `context` is logged by hash and nothing else.
- One period only, the UTC day, and no velocity limits. The budget is this evaluator's; the ceiling the network keeps is a separate contract, on testnet only.
- It does not tell the owner that a payment is waiting, and it has no page to decide on: the
  owner runs a command. Reviews live in one JSON file, which suits one evaluator process.
- It reads x402 offers and MPP Stellar charge offers (the `request` of the challenge), the second from version 0.0.2. An offer in any other format fails `offer.match`.
- It co-signs `transfer` on OpenZeppelin smart accounts with an Ed25519 evaluator signer and the
  `preimage-v1` digest, and nothing else. It does not hold payments in escrow: the evaluator that
  does is `apps/site/src/api/evaluator.ts`.
- No authentication on the HTTP endpoint. Verdicts are only issued for the payers in the policy,
  but anyone who can reach the port can ask. Put it behind your own access control.

## Tests

`pnpm test`: 94 tests, 25 of them on the daily budget and 18 on giving back what was never paid. The policy alone, the tool called through an MCP client with each verdict
checked by `verifyVerdict`, the authorization path (what is co-signed, and each way an
authorization is refused) and held payments: approved, rejected, used twice, used for another
payment, lapsed, and two questions arriving together.

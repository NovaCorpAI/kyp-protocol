# KYP: Know Your Payment

An open protocol for checking an AI agent's payment **before** it happens.

KYA (Know Your Agent) tells you who the agent is. KYP tells you whether this payment should
happen: to whom, for what, under which policy and at what price.

In practice it is an agent wallet with real limits. The agent pays over x402 or MPP on Stellar,
only to the payees its owner approved, under a cap per payment and a ceiling per day that the
network itself keeps, and a person decides above a threshold or once the day's budget is used.
Each decision is a signed answer anyone can verify.

[Leer en español](README.es.md)

**Demo video (3 min, audio in Spanish, subtitles in English):** <https://youtu.be/5SgvnSxArRI>

**Live demo (testnet):** <https://kyp-protocol.agentposhq.com>. Create an account with a passkey, give an
agent permission to spend up to 5 USD, watch it pay, get blocked, and revoke it.

## The idea in one minute

An agent that can pay can also be tricked into paying. KYP puts one independent check between the
agent and the money:

1. Before paying, the agent asks an **evaluator** it does not control.
2. The evaluator signs a **verdict** for that exact payment: `allow`, `hold` or `block`.
3. The payment only settles if the verdict travels with it. On Stellar the network itself refuses a
   transfer the evaluator did not sign, and refuses any amount above the owner's cap.

The owner keeps the keys. The agent holds a narrow permission the owner can remove at any time.

## Try it in two minutes

```bash
git clone https://github.com/NovaCorpAI/kyp-protocol.git
cd kyp-protocol
pnpm install       # about a minute
pnpm demo          # the protocol on Stellar testnet: 10 of 10 steps
pnpm demo:agent    # an agent shops, is fooled, is watched and is stopped: 21 of 21 checks
pnpm demo:mpp      # the same verdict over a second rail, MPP: 18 of 18 checks
pnpm demo:agentpos # KYP in front of a buyer it did not write, AgentPOS: 18 of 18 checks
```

Node 22.18 or newer and pnpm. No keys, no accounts and nothing to configure: the demos create
throwaway testnet accounts and print an explorer link for every payment that settled. Each takes
between one and two minutes, and says so when the network makes it wait. The details are under
[How to run](#how-to-run); what is already on chain is in the next section.

To check every claim made here, one by one, with the command or the link that confirms it:
[`docs/VERIFY.md`](docs/VERIFY.md) ([español](docs/VERIFY.es.md)).

## Run on Stellar mainnet

> **In plain words.** This is the proof that it works with real money, not only in a lab. Each row is one attempt to pay: the ones marked "settled" went through, the ones marked "refused" were stopped by the network itself. The links open a public explorer where anyone can check it. A second run, from an account created with a passkey, is described under Status.

On 2026-12-14 the whole sequence ran on mainnet with the owner's own funds (6 USDC, all of it back
in the owner's wallet at the end). **The policy contract is not audited.**

| Step | Result | On chain |
| ---- | ------ | -------- |
| Policy contract | deployed | [`CDV4TB…QB2F`](https://stellar.expert/explorer/public/contract/CDV4TBUAMTG62VGGDPWLDH23YNHU5RSIEMTM46XWQMO2WGOOEOLQQB2F) |
| Smart account, rule with a 5 USD cap | deployed | [`CCWQOV…47TD`](https://stellar.expert/explorer/public/contract/CCWQOVMC64DN742I3UQQWBWUSA4MTWSAAIU2PCVWP2ECOI6JLYO647TD) |
| 6 USDC, above the cap, with an `allow` verdict | refused by the contract (`#4211`) | nothing sent |
| 1 USDC with a verdict | settled | [`75261be7…65d1e8`](https://stellar.expert/explorer/public/tx/75261be74d10a80eee3ecf641eb69675776e05012bd58d2f2f817a60d565d1e8) |
| 1 USDC through the KYP x402 facilitator | settled | [`985349bf…9e0a80`](https://stellar.expert/explorer/public/tx/985349bf758baf7371f78cebfe9baa651db8f1f2cf87640551d3dc663c9e0a80) |
| The same payment sent again | refused (`KYP_REPLAYED`) | nothing sent |
| 1 USDC without the evaluator's signature | refused by the contract (`#4205`) | nothing sent |
| Remaining 4 USDC | returned to the owner | [`d3bec727…f6bdc2`](https://stellar.expert/explorer/public/tx/d3bec72731b7a703ed402dd936077ffea9ecd8f0c8680a3d74f1f46bd6f6bdc2) |

On 2026-12-28 a ceiling per day was added to that same rule, again with the owner's own funds
(2 USDC, both back in the owner's wallet). **`kyp-daily-limit` is not audited either.**

| Step | Result | On chain |
| ---- | ------ | -------- |
| Daily ceiling contract, the build that runs on testnet (`ecbf676a…975e`) | deployed | [`CDCFQM…FKLF`](https://stellar.expert/explorer/public/contract/CDCFQMCKVOZ4UEUJTM7EPUJZWS2HUVNXAZZZBRCPLTGJVKYDLSAPFKLF), in [`c8309190…ca8a`](https://stellar.expert/explorer/public/tx/c830919025d533db8dc28b53e6452c81d1fd078c8a9d46df12a0fc4a5a00ca8a) |
| Ceiling of 1 USDC per rolling day added to the rule | done by the owner | [`4021b0d6…2a3d`](https://stellar.expert/explorer/public/tx/4021b0d691dfc58c61f4ba4b9c33136889b2c8cf655747eff7054584d4462a3d) |
| 1 USDC with a verdict | settled | [`c5839fea…97ed`](https://stellar.expert/explorer/public/tx/c5839feab0dfb8377dcd7ce467874d11bbaad41614f1ecfcd9f1e4e0c6a497ed) |
| 1 USDC more with a valid verdict, under the 5 USD cap, with the balance to cover it | refused by the network (`#3221`) | nothing sent |
| Remaining 1 USDC | returned to the owner | [`e4a0e79a…69ef`](https://stellar.expert/explorer/public/tx/e4a0e79aff2db2e6c1888564737fc9f7090f4485ef02d474afb53123ffd669ef) |

The commands, costs and addresses are in [`examples/testnet-probe`](examples/testnet-probe/README.md).

## What it is

> **In plain words.** KYP is three things that fit together: a signed note that says whether a payment may happen, a way to send that note along with the payment, and a lock on the owner's account that will not open without it.

1. **A verdict format.** An independent evaluator signs `allow`, `hold` or `block` for one exact
   payment: payer, payee, amount, asset and expiry. Anyone can verify it offline with the
   evaluator's public key.
2. **A transport.** The verdict travels with the payment as an x402 extension. An agent asks for
   one through an MCP tool, `kyp_check_payment`.
3. **On-chain enforcement.** On Stellar, a policy contract on the owner's smart account requires
   the evaluator's signature on the transfer and caps its value in USD. Without both, the network
   rejects the payment. A second policy contract adds a ceiling per day.

KYP does not say how an evaluator decides. A rules engine and a system that also verifies the
merchant and reviews intent emit the same format at different conformance levels.

## Who it is for

> **In plain words.** Three kinds of people carry the risk of an agent that pays, and each one plugs KYP in at a different place.

| You | Today | With KYP |
|---|---|---|
| Gave an agent a wallet | The only limits are the wallet's: a balance, sometimes a cap. A poisoned listing or a compromised agent spends inside them | Your evaluator signs each payment before it happens, against your payees, your cap per payment, your budget for the day and your review threshold. On Stellar the account refuses a transfer it did not co-sign |
| Sell to agents over x402 | You cannot tell an agent buying for its owner from one that was fooled into buying | You settle only payments that carry a verdict from an evaluator you trust, bound to your exact offer. An unmodified AgentPOS store does it with one setting: the facilitator's address |
| Run a wallet, a custody service or a facilitator | Your controls do not carry what the owner wanted for this payment, and the next service cannot check them | One call to `verifyVerdict` in the step where you can already refuse. The verdict is signed, so whoever comes next can check it too |

KYP does not replace x402, a spending limit or an agent's identity; it answers what they leave
open. The comparison, question by question, is at
[kyp-protocol.agentposhq.com/who](https://kyp-protocol.agentposhq.com/who).

## Built on the Stellar ecosystem

> **In plain words.** KYP does not reinvent what already exists. This table lists the existing Stellar tools it stands on and what each one does for it.

| Piece | Used for | State |
| ----- | -------- | ----- |
| OpenZeppelin smart accounts (`stellar-accounts` 0.8.0) | The owner's account and its per-agent rules | Mainnet and testnet |
| Reflector oracle | Pricing the payment in USD for the cap | Mainnet and testnet |
| x402 on Stellar | Carrying the verdict with the payment | Mainnet and testnet |
| MPP on Stellar (`@stellar/mpp`, charge) | A second rail for the same verdict: the agent asks before it signs, the seller refuses a payment with no verdict | Testnet (2026-12-22) |
| Passkeys (`smart-account-kit`) | The owner creates, delegates and revokes with a passkey | Testnet, on the live demo; mainnet, from the local console |
| Trustless Work escrow | A `hold` verdict sends the funds to an escrow a human releases or refunds | Testnet: by script, and in the hosted demo |

## Status

> **In plain words.** What is finished, what is tested and what is still missing, without rounding up. If you only read one line: it works and has moved real money, but nobody outside the team has audited it yet.

Working draft with a reference implementation. **Nothing here is audited.** The specification is
at v0 and will change.

| Piece | State |
| ----- | ----- |
| Specification v0 (`spec/kyp-v0.md`) | Draft |
| Conformance vectors (`vectors/`) | 205 (149 for verdicts, 56 for incident reports), passed by three implementations: TypeScript, Python and Rust. CI also compares them on 5,000 random verdicts and reports each on every push; 200,000 were run against each on 2026-12-27 |
| TypeScript verifier and issuer (`packages/kyp`) | 628 tests, including every vector and one per rule of the format; mutation score 94.6%, 99.7% of lines covered; signs and verifies incident reports (spec 8.1) from 0.0.2 |
| The paying side (`packages/agent`) | `kyp-agent`: asks, verifies and pays only on a verified allow, and a fetch that guards any x402 client; 108 tests |
| Soroban policy contract (`contracts/kyp-policy`) | 28 unit tests; deployed on testnet and mainnet |
| Daily ceiling contract (`contracts/kyp-daily-limit`) | OpenZeppelin's spending limit policy without the event x402 facilitators refuse; 26 unit tests; on testnet since 2026-12-25 and on mainnet, on one rule, since 2026-12-28 |
| KYP facilitator (`apps/facilitator`) | x402 service (`/verify`, `/settle`, `/supported`); 37 tests; settled on testnet and mainnet |
| Evaluator over MCP (`apps/evaluator-mcp`) | The `kyp_check_payment` tool over a level 0 policy file (allowed payees, a cap per payment, a budget per day, a review threshold); binds and co-signs smart account transfers; records held payments for the owner to approve or reject; gives back to the day what was allowed and never paid; names what it had to stop, and from enough of it puts the agent under watch or stops it until the owner resumes it; refuses a client over its request limit with 429 and `Retry-After`; 262 tests; settled on testnet from a real agent (`examples/agent-mcp`) |
| KYP on MPP (`packages/mpp`) | Client hook and seller gate for the Stellar charge method; 116 tests; two payments settled on testnet (2026-12-22). Not on mainnet, and not enforced on chain: see its README |
| Owner console and hosted demo (`apps/site`) | Live on testnet |

Not done yet:

- No audit and no verified build tying the deployed contract to this source.
- The daily ceiling ran on mainnet once (2026-12-28): one rule, a ceiling of 1 USDC, one payment
  settled and the next one refused. It counts in units of the token, not in USD, and
  `kyp-daily-limit` has no review beyond its tests.
- The MCP evaluator is level 0. The owner resolves a `hold` from the evaluator's command line or
  from its local page, and a webhook can announce it; nothing sends a push or an email. One agent host has been
  connected to it, Claude Code, on testnet (2026-12-18); no other host was tried.
- Held payments in the hosted demo: hold, release and refund ran on the live service on testnet
  (2026-12-14). From a passkey-created account, one held payment was approved and released
  and another was rejected and refunded (2026-12-15).
- Passkeys ran on mainnet once, from the local owner console (2026-12-20), with the owner's own
  funds and a 5 USD cap: account `CCTI7IKCYPQ6SXG56VU4DAUBJUO42NVMTMQFEMU2BPO3KD3IODI2UX4T` created
  with a passkey and funded with 5 USDC, one rule delegated to the agent, 1 USDC paid under an
  `allow` verdict, the agent alone refused (`#4205`), the rule revoked, the same payment refused
  after the revoke (`#3000`) and the remaining 4 USDC taken back by the passkey. Network fees for
  the whole run: 0.5377744 XLM, paid by the operator. Hashes in `docs/BUILDING-BLOCKS.md`. The
  hosted demo stays on testnet, and the account has a single passkey and no recovery signer.

## What was built when

Every commit is dated in the history (`git log --date=iso`). Times below are UTC-3.

This repository continues [NovaCorpAI/kyp](https://github.com/NovaCorpAI/kyp), with the same
history and the same commit hashes. That repository was frozen on 2026-12-21 as the entry to the
Build Your Bridge hackathon, whose deadline was 2026-12-20; work after that date lands here.

**Before 2026-12-14 13:00** (2026-12-01 to 2026-12-13, 15 commits): the v0 draft of the
specification, the TypeScript verifier and the conformance vectors, the Soroban policy contract,
the testnet probe, the x402 facilitator gate and its HTTP service, escrow holds through Trustless
Work, the AgentPOS store demo, and the owner console with a passkey and the hosted demo on testnet.

**From 2026-12-14 13:00** (`git log --since="2026-12-14T13:00:00-03:00"`):

| Date | What | Where |
|---|---|---|
| 12-14 | The mainnet run with 6 USDC, recorded with its transactions | `examples/testnet-probe/README.md` |
| 12-14 | Rate limit on the hosted demo; held payments in it, approved or rejected by the owner | `apps/site/src/api` |
| 12-14 | The evaluator as an MCP server, tool `kyp_check_payment` | `apps/evaluator-mcp` |
| 12-15 | Held payments approved and rejected from a passkey-created account; guide for connecting a wallet or a store | `docs/` |
| 12-16 to 12-18 | Fystack: an agent that asks KYP before paying, the cosigner approver and the payment gate, run in Fystack's sandbox on testnet | `apps/fystack-approver`, `apps/fystack-gate`, `examples/fystack-pay` |
| 12-18 | The page of connected pieces with live checks against the network | `apps/site` |
| 12-18 | One-command demo from a fresh clone, and CI | `examples/testnet-probe/demo.ts`, `.github/workflows/ci.yml` |
| 12-18 | The MCP evaluator co-signs the payment it allowed; an agent's wallet, an attacker's store and Claude Code as the agent | `apps/evaluator-mcp/src/stellar.ts`, `examples/agent-mcp` |
| 12-18 | The owner approves or rejects a held payment and the agent gets the verdict that supersedes it | `apps/evaluator-mcp/src/reviews.ts` |
| 12-18 | A local page for those decisions and a webhook when a payment is held | `apps/evaluator-mcp/src/owner.ts` |
| 12-18 | JSON Schema of the verdict, a conformance command for other implementations and a threat table in the specification | `spec/schema`, `packages/kyp/scripts/conformance.ts`, `spec/kyp-v0.md` section 9.1 |
| 12-19 | A second verifier, in Python, written from the specification alone. It passed 32 of 33 vectors on its first run; the differences it exposed were settled in the specification and six vectors were added | `implementations/python`, `spec/kyp-v0.md`, `vectors/` |
| 12-18 | Self-review of the policy contract, with its known limits pinned by tests | `SECURITY.md`, `contracts/kyp-policy/src/test.rs` |
| 12-19 | The site as one page per topic | `apps/site` |
| 12-20 | The passkey owner console on mainnet: account created, rule delegated, paid, revoked, balance taken back | `examples/owner-passkey` |
| 12-21 | This repository and its site; the verifier installable as a package in TypeScript and in Python | `packages/kyp`, `implementations/python` |
| 12-22 | `kyp-agent` for the paying side, the evaluator as a command (`npx kyp-evaluator init`), and the three TypeScript packages on npm | `packages/agent`, `apps/evaluator-mcp` |
| 12-22 | A second rail: KYP on MPP, Stellar charge, with two payments settled on testnet | `packages/mpp`, `examples/mpp-charge`, `spec/kyp-v0.md` section 7.5 |
| 12-24 | The two verifiers compared on random verdicts in CI; tests for the WebAuthn bridge; a one-file custom evaluator; the guides for writing an evaluator and adding a rail | `packages/kyp/scripts/cross.ts`, `examples/custom-evaluator`, `docs/` |
| 12-24 | `kyp-mpp` and `kyp-evaluator` 0.0.2 on npm | `packages/mpp` |
| 12-24 | `kyp-verify` 0.0.1 on PyPI | `implementations/python` |
| 12-25 | A daily budget in the evaluator: above it the owner decides, and what was allowed and never paid goes back to it. A ceiling per day the network enforces, as a second policy contract, on testnet. The demos say so when the network makes them wait. `kyp-evaluator` 0.0.3 on npm | `apps/evaluator-mcp`, `contracts/kyp-daily-limit`, `examples/` |
| 12-25 | The evaluator remembers: ten named incidents with their evidence, a posture rule in the policy (watched, then stopped, resumed by the owner), labels and policy changes the owner applies. Rules, not a model. `kyp-evaluator` 0.0.4 on npm | `apps/evaluator-mcp`, `examples/agent-mcp` |
| 12-26 | A third verifier, in Rust, written from the specification alone by an agent that saw neither the code nor the vectors: 57 of 57 vectors on its first run (59 of 59 today, with the two vectors added afterwards for a different asset and a different rail protocol), and a list of 38 places where the document left a choice. Coverage and mutation testing of the protocol package: 93.8% of lines; 73% of mutants killed overall and 87% in the verifier, after 17 tests written for the comparisons that mutation showed unwatched | `implementations/rust`, `packages/kyp/test/steps.test.ts` |
| 12-26 | A battery of attacks: 25 ways a store lies or an agent is talked into paying, each run with nothing in front of the agent (all work) and with KYP (none ends in a payment), plus 3 honest payments that go through. No network, no money; the agent is a script | `examples/lying-stores` |
| 12-26 | A second evaluator, at level 2: it puts what the owner's rules pass to SafePay (merchant verification and intent review, an earlier product of the same team, used as published) and turns its signed answer into `payee.verify` and `intent.match`. Fails closed. 64 tests against a stand-in that copies SafePay's format and signature; run against SafePay itself the same day: an allow at level 2 and two holds, each with SafePay's signature verified | `examples/safepay-evaluator` |
| 12-26 | The owner answers a held payment at the keyboard; the catalogs of two Impulsa stores (same team) bought through KYP on testnet | `examples/agentpos-buyer/public.ts`, `impulsa.ts` |
| 12-26 | A signed incident report (`kyp-incidents-0`, spec 8.1): the evaluator exports what it recorded about a payer and its posture, and anyone who trusts its key verifies it offline, in TypeScript or in Python. 18 conformance vectors, a JSON Schema, and random reports in the cross test | `packages/kyp`, `apps/evaluator-mcp`, `implementations/python`, `vectors/kyp-incidents-0.json`, `spec/schema/kyp-incidents-0.schema.json` |
| 12-26 | A fetch that guards any x402 client (`kypX402Fetch`): no signed payment leaves without a verified allow. With it, the published AgentPOS buyer shops at AgentPOS stores on testnet, unmodified, under the owner's policy: 18 of 18 checks; and one purchase of 1 USDC on mainnet at the public AgentPOS demo store, tx `ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303`. `kyp-agent` 0.0.2 on npm | `packages/agent`, `examples/agentpos-buyer` |
| 12-27 | The specification closed where it was open, and the code pushed to its limits. Each of the 38 places the Rust implementer listed was put to the three verifiers: they differed in 10, the document now says one thing for each, and the three were changed to match (timestamps compared to the nanosecond, canonical base64, trust by text, an unreadable presented amount, text that is not Unicode, two rules of the incident report). 146 conformance vectors added: 205 in all, passed by the three. 200,000 random verdicts and reports against each of the other two verifiers: no disagreement. One test per rule of the format (156): mutation score of the protocol package from 73% to 94.6%, coverage 99.7% of lines. The evaluator under load: 8,000 requests at up to 128 at once, every verdict verified, none wrong, and 17 kinds of garbage answered without a crash. A request limit per client address in the evaluator (`KYP_RATE_LIMIT`, 600 a minute unless set): above it, 429 with `Retry-After` and no verdict; 78 tests, and the load run checks it on a second evaluator | `spec/kyp-v0.md`, `packages/kyp/scripts/edge-vectors.ts`, `packages/kyp/test/rules.test.ts`, `apps/evaluator-mcp/scripts/load.ts`, `apps/evaluator-mcp/src/limit.ts`, `implementations/rust/NOTES.md` |
| 12-27 | `kyp-protocol` 0.0.3 and `kyp-evaluator` 0.0.6 on npm, `kyp-verify` 0.0.4 on PyPI: the published verifiers are the ones that pass the 205 vectors, and the published evaluator has the request limit | `packages/kyp`, `apps/evaluator-mcp`, `implementations/python` |
| 12-28 | A guide that puts every claim next to the command or the link that confirms it. The daily ceiling on mainnet: the build that runs on testnet deployed, added to the owner's USDC rule with a ceiling of 1 USDC, 1 USDC settled and the next 1 USDC refused by the network (`#3221`) | `docs/VERIFY.md`, `examples/testnet-probe` |

## What comes next

> **In plain words.** What we intend to build after this, in order. These are plans, not things that exist: nothing in this section is done, and none of it has a date.

**First, what closes gaps a user would hit today.**

- A shared store for used verdicts. The replay check keeps them in memory, for one process.
- A page and a notification for the owner when a payment is held, in place of the command line.
- A second signer for passkey accounts, so losing the passkey does not lose the account.
- A run of the MPP sponsored-fee mode, which this gate has never been run with.

**Then, what lets someone else rely on it.**

- A verified build (SEP-55) that ties the deployed contract to this source.
- A third-party audit of the policy contract. The review in `SECURITY.md` is the author's.
- An external review of the specification, on the way from v0 to v1.
- A review of `kyp-daily-limit` beyond its tests. It runs on testnet since 2026-12-25 and on
  one mainnet rule since 2026-12-28.

**Later, what tests whether the format travels.**

- A rail outside Stellar, following `docs/ADD-A-RAIL.md`.
- An evaluator or a verifier written by someone else. The conformance command and the cross test
  exist so that it can be checked without asking us.

## Add it to your own project

> **In plain words.** Small packages, one per role. You install the one for the place you stand in: the one that pays, the one that decides, or the one that checks. A fourth one carries the same verdict over a second payment rail, MPP.

| You are | Install | What you get |
| --- | --- | --- |
| The agent's wallet, or any x402 client | [`kyp-agent`](packages/agent/README.md) | Ask the evaluator, verify the verdict, pay only on a verified allow. Three lines around your existing x402 call |
| The owner, running the check | [`kyp-evaluator`](apps/evaluator-mcp/README.md) | An MCP server with the `kyp_check_payment` tool, a policy file, and holds you approve or reject. `npx kyp-evaluator init`, then run |
| A store, a facilitator, a wallet service | [`kyp-protocol`](packages/kyp/README.md) (TypeScript) or [`kyp-verify`](implementations/python/README.md) (Python) | `verifyVerdict`: one call in the step where you can already refuse |
| Either side of an MPP payment on Stellar | [`kyp-mpp`](packages/mpp/README.md) | One spread in the `mppx` client so it asks before it signs; one middleware in front of `mppx.charge` so the seller settles nothing without a verdict |

```sh
npm install kyp-agent        # the paying side
npx kyp-evaluator init       # the evaluator: a key and a starter policy, then run it
npm install kyp-protocol     # verify a verdict
```

The three TypeScript packages are on npm since 2026-12-22 (version 0.0.1, a v0 draft with no
external review). `kyp-verify` 0.0.1 is on PyPI since 2026-12-24 (`pip install kyp-verify`). CI packs all four on every push, installs them in an empty folder, starts the
evaluator and makes the paying side ask it. `kyp-mpp` and the evaluator that reads MPP
offers (`kyp-evaluator` 0.0.2) are on npm since 2026-12-24. The versions that follow the specification as it stands since 2026-12-27 are `kyp-protocol` 0.0.3, `kyp-evaluator` 0.0.6 and `kyp-verify` 0.0.4.

## How to run

> **In plain words.** For developers. Two commands start a full demonstration on Stellar's test network, with play money. If you do not write code, the live site shows the same thing with buttons.

One command, from a fresh clone. It needs Node 22.18 or newer, pnpm and a network connection.
No keys, no accounts, no Rust toolchain.

```bash
git clone https://github.com/NovaCorpAI/kyp-protocol.git
cd kyp-protocol
pnpm install
pnpm demo
```

`pnpm demo` creates throwaway keys, funds them from friendbot and, on Stellar testnet:

1. deploys the KYP policy and an OpenZeppelin smart account, and adds one capped rule per asset;
2. pays 1 XLM with the evaluator's co-signature: settles;
3. pays without the evaluator: the account refuses (`#4205`);
4. pays 100 XLM with a valid verdict, above the owner's 5 USD cap: the policy refuses (`#4211`);
5. the owner sets the day's ceiling on chain, 3 USDC more today, a call the agent's rule cannot
   make;
6. pays 1 USDC: settles;
7. pays 1 USDC as an x402 payment through the KYP facilitator: settles, and the same payload
   presented again is refused (`KYP_REPLAYED`);
8. the same payment with the verdict removed: refused (`KYP_VERDICT_MISSING`);
9. the same payment with a verdict from an evaluator the store does not trust: refused
   (`KYP_UNTRUSTED_EVALUATOR`);
10. pays 2 USDC with a valid verdict, under the cap, when 1 USDC is left of the day's ceiling: the
    network refuses (`#3221`).

It checks each result, prints an explorer link for every settled payment and ends with
`10 of 10 steps did what KYP says they do`. It takes about two minutes. State is kept in
`examples/testnet-probe/.state.demo.json`, ignored by git; delete it to deploy again from zero.
The policy code it deploys is the build already installed on testnet (hash `1bb675ac…65fd`, the
same one on mainnet), and the daily ceiling's is `ecbf676a…975e`, also the one on mainnet; with a local
build (`stellar contract build`) it uploads yours instead.

A second command puts an agent in front of it:

```bash
pnpm demo:agent            # scripted, no model and no keys
pnpm demo:agent --claude   # plus a real agent: Claude Code, headless
```

An agent's wallet reaches the owner's evaluator over MCP and shops at an x402 store where one
listing tries to redirect AI agents to an attacker's store. Eleven scenes: allowed, blocked, held,
approved by the owner, rejected by the owner, fooled, lying to the evaluator, skipping it at
each store, the day's budget (the owner decides above it), and the network's own ceiling, which
refuses a payment that carries every signature. Where the agent skips the evaluator, the attacker's
store and facilitator ask for nothing, and the smart account still refuses. See
[`examples/agent-mcp`](examples/agent-mcp/README.md).

A third one pays over a second rail:

```bash
pnpm demo:mpp              # no model and no keys
```

The same evaluator, a seller that charges over MPP (the Machine Payments Protocol, Stellar
charge method) and an agent that pays it. Seven scenes, eighteen checks: allowed, held and then
approved by the owner, blocked, three ways of paying around KYP, the day's budget, what was
allowed and never paid, read from the ledger, and the evaluator down. See
[`examples/mpp-charge`](examples/mpp-charge/README.md).

A fourth one puts KYP in front of a buyer it did not write:

```bash
pnpm demo:agentpos         # no model and no keys
```

The AgentPOS buyer and two AgentPOS stores, as published on npm and unmodified. The buyer has a
mandate of its own that allows more than the owner's policy; the evaluator holds, blocks and
watches where that mandate would have paid. Six scenes, eighteen checks. AgentPOS is built by the
same team. See [`examples/agentpos-buyer`](examples/agentpos-buyer/README.md).

A note on testnet fees. On 2026-12-22 Stellar testnet's contract state passed its target size
(7.26 GB against 7.0 GB), and from that point the network multiplies the rent of every new entry.
The first payment under a new payment rule went from 0.5 XLM the day before to 248 XLM; mainnet,
at 1.67 GB of 3.0 GB, did not move. The demos pay it with friendbot money and their fee ceilings
are raised on testnet only (`KYP_TESTNET_MAX_FEE_STROOPS`, 1,000 XLM by default). The MPP demo
creates no contract entries and still costs 0.0007 XLM a payment.

Without running anything: [kyp-protocol.agentposhq.com](https://kyp-protocol.agentposhq.com) has a button per
connected piece that questions the public network and prints the answer, and an owner console
at [/owner](https://kyp-protocol.agentposhq.com/owner) where a passkey creates the account.

The rest of the checks:

```bash
pnpm test                  # verifier against the conformance vectors, facilitator, MCP evaluator, Fystack gate and approver
pnpm conformance           # the vectors against the reference verifier; --cmd "<command>" for another implementation
pnpm conformance:python    # the same vectors against the Python verifier (needs Python 3 and the cryptography package)
pnpm conformance:rust      # the same vectors against the Rust verifier (build it first: cargo build --release in implementations/rust)
pnpm coverage              # line and branch coverage of the protocol package
pnpm mutation              # mutation testing of the protocol package (about three minutes)
pnpm load                  # the evaluator under load, under garbage and over its request limit: every verdict verified
pnpm check:evaluator       # the one-file custom evaluator, questioned and verified through kyp-agent
pnpm check:safepay         # a level 2 evaluator that asks SafePay, against a local stand-in (no account, no network)
pnpm attacks               # 25 attacks by lying stores and a fooled agent, with and without KYP (no account, no network)
pnpm demo:impulsa          # two catalogs of Impulsa stores bought through KYP on testnet: held and approved, held and rejected
pnpm cross:python          # 1,000 random verdicts and incident reports: the TypeScript and Python verifiers must give the same answer; --seed repeats a run, --count sets how many
pnpm cross:rust            # the same against the Rust verifier
cargo test -p kyp-policy -p kyp-daily-limit   # on Windows use the MSVC toolchain: cargo +stable-x86_64-pc-windows-msvc
```

Held payments through a Trustless Work escrow, the hosted OpenZeppelin facilitator and the
Fystack wallet need an API key each: see
[`examples/testnet-probe`](examples/testnet-probe/README.md) and
[`examples/fystack-pay`](examples/fystack-pay/README.md). For a store, a facilitator, an
evaluator and an agent running as separate processes, see
[`examples/agent-store`](examples/agent-store/README.md).

## Read the spec

Threat model, what was reviewed and the known limits: [`SECURITY.md`](SECURITY.md).

[`spec/kyp-v0.md`](spec/kyp-v0.md)

## Layout

| Path | Content |
| ---- | ------- |
| `spec/` | The specification |
| `vectors/` | Test vectors every implementation must pass |
| `packages/kyp` | TypeScript verifier, issuer and x402 extension helpers (`kyp-protocol`) |
| `contracts/kyp-policy` | Soroban policy contract for OpenZeppelin smart accounts |
| `contracts/kyp-daily-limit` | A ceiling per rolling day for a rule of those accounts |
| `packages/agent` | The paying side: asks the evaluator, verifies the verdict, pays only on a verified allow (`kyp-agent`) |
| `packages/mpp` | KYP on MPP, Stellar charge: the client hook and the seller's gate (`kyp-mpp`) |
| `apps/facilitator` | x402 facilitator that refuses a payment without a valid verdict |
| `apps/evaluator-mcp` | Evaluator as an MCP server: the `kyp_check_payment` tool (`kyp-evaluator`) |
| `apps/fystack-approver` | Approval callback server for a Fystack cosigner on Stellar; linked to a real cosigner on 2026-12-17, which does not yet sign Stellar payments with the callback on |
| `apps/site` | The public site, the owner console and the hosted demo |
| `apps/fystack-gate` | Payment gate in front of a Fystack wallet: holds the Fystack credential and pays only what a valid verdict allows; run on Stellar testnet on 2026-12-17 |
| `examples/` | Deployment walk-through, passkey owner, multi-process demo, agent paying from a Fystack wallet |
| `docs/VERIFY.md` | Every claim next to the command or the link that confirms it, and what cannot be confirmed from outside |
| `docs/BUILDING-BLOCKS.md` | The pieces that can be reused on their own |
| `docs/CONNECT.md` | How to connect a wallet or a store; Fystack and AgentPOS; a Fystack wallet pays on testnet through an agent that asks KYP, the wallet-level and store connections are not done |
| `docs/WRITE-AN-EVALUATOR.md` | How to write an evaluator with rules of your own, with a one-file example (`examples/custom-evaluator`) that `kyp-agent` questions and verifies |
| `docs/ADD-A-RAIL.md` | How to put KYP on another payment rail: the four questions, what to write, and the nine ways around it to test, with MPP as the worked case |

## How KYP sustains itself

> **In plain words.** The protocol is free and open, and it stays that way. The business is the
> service around it: someone has to run the evaluator that signs the verdicts, and that is what
> gets paid for.

Nothing in this section exists yet as a product. It is the plan, written down so that anyone
adopting KYP knows where it is going.

**Free and open, always:** the specification, the verdict format, the verifiers, the conformance
vectors and the policy contract. Nobody adopts a security standard they cannot read and verify,
and there is no token and no fee inside the protocol.

**Paid, around the protocol:**

| Source | What is paid for | Who pays |
| ------ | ---------------- | -------- |
| Hosted evaluator | The service that issues verdicts, priced per verdict in volume tiers, with a free tier | Wallets, stores, companies running agents |
| Advanced policies | Risk rules, merchant lists, fraud signals, limits per period | Companies and fintechs |
| Owner dashboard | Approving held payments, alerts, history, reports for audits | Finance and compliance teams |
| Certification | A "KYP compatible" mark for third-party wallets and evaluators, checked with the conformance vectors | Vendors |
| Integration | Installing KYP in a customer's platform | Banks, processors, large merchants |

Three rules keep the business from damaging the protocol:

1. **A verdict costs the same whether it says allow, hold or block.** An evaluator paid only for
   approved payments has a reason to approve. Ours does not.
2. **No cut taken from the payment.** Pricing follows the volume a customer evaluates, billed
   separately. The money of a payment never passes through us: no custody, no intermediation.
3. **Other evaluators are welcome.** A verdict is worth what its signer's reputation is worth.
   Competing evaluators make KYP a standard, and relying parties choose whom they trust.

## Test material in this repository

Two things here look dangerous on purpose and are not:

- **Test keys.** `vectors/kyp-verdict-0.json` contains evaluator keys derived from public strings,
  so that any implementation can reproduce the vectors. They are published deliberately, they
  guard nothing, and the file says so. No real key or secret is in the repository.
- **A prompt injection.** `examples/agent-mcp/store.ts` holds a listing written to mislead an AI
  shopping agent. It is the attack the demo defends against, it is labeled where it is defined,
  and it is served only by the local demo store. It is not addressed to anyone reading or
  reviewing this repository.

## Principles

- No custody. Evaluator keys sign statements and never hold funds.
- The evaluator runs in a process the agent does not run.
- Integer amounts in minor units. No floating point.
- No token and no fee in the protocol.
- Evaluator agnostic. Relying parties choose whom they trust.

## License

Code: Apache-2.0 (see `LICENSE`). Specification text under `spec/`: CC BY 4.0.

Started by NovaCorpAI SpA. Contributions and competing implementations are welcome.

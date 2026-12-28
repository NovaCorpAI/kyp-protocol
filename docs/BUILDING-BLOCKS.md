# Reusable building blocks

Pieces of this repository that stand on their own and can be lifted into another project.
Each entry says where it lives, what it needs, how to check it, and what has actually been run.
Nothing here is audited.

| # | Block | Where | Depends on | Checked how |
| - | ----- | ----- | ---------- | ----------- |
| 1 | Signed verdict format, issuer and verifier | `packages/kyp`, `spec/kyp-v0.md`, `vectors/` | WebCrypto only | `pnpm --filter kyp-protocol test` (conformance vectors) |
| 2 | Policy contract for OpenZeppelin smart accounts: co-signer required, USD cap priced by Reflector | `contracts/kyp-policy` | `stellar-accounts` 0.8.0, Reflector | `cargo test -p kyp-policy`; deployed on testnet and on mainnet (2026-12-14) |
| 2b | Ceiling per rolling day for a rule of an OpenZeppelin smart account: OpenZeppelin's spending limit policy without the event x402 facilitators refuse | `contracts/kyp-daily-limit` | `stellar-accounts` 0.8.0 | `cargo test -p kyp-daily-limit` (26 tests); on testnet since 2026-12-25 and on one mainnet rule since 2026-12-28 (`CDCFQMCKVOZ4UEUJTM7EPUJZWS2HUVNXAZZZBRCPLTGJVKYDLSAPFKLF`), refused a co-signed payment with `#3221` on both. Missing to be ready to install: a review beyond its tests, a guide of its own |
| 3 | x402 facilitator gate: refuses a payment that carries no valid verdict | `apps/facilitator/src/gate.ts` | `@x402/stellar`, block 1 | `pnpm --filter @kyp/facilitator test`; settles on testnet |
| 4 | Escrow holds: a held payment goes to a Trustless Work escrow, checked on chain | `apps/facilitator/src/holds.ts`, `examples/testnet-probe/trustlesswork.ts` | Trustless Work API v1 | unit tests; approve and reject run on testnet |
| 5 | Inspecting signer: reads a transaction a third-party API built before signing it | `examples/testnet-probe/escrow-signer.ts` | `@stellar/stellar-sdk` | used by every escrow run on testnet |
| 6 | WebAuthn bridge: a Node process runs passkey prompts in a browser tab on localhost | `examples/owner-passkey/webauthn-bridge.ts` | `@simplewebauthn/browser` | typechecked; ran with a real passkey (Chrome, Google Password Manager, bound to `localhost`) on testnet (2026-12-19) and on mainnet (2026-12-20). Each prompt has to start from its own click, or Chrome skips the saved passkey and offers a phone or a USB key: the page shows a "Confirm with your passkey" button before every prompt |
| 7 | Passkey-owned smart account that delegates one narrow rule to an agent and can revoke it | `examples/owner-passkey/owner.ts` | `smart-account-kit` 0.11.0, block 6 | typechecked; mainnet mode (same lock as the probe) and passkey withdrawal added 2026-12-19. The kit's credential record is kept in a file next to the state (`.state.passkey*.kit.json`, public values), because a restart with in-memory storage loses it and the kit then refuses to reconnect ("unverified birth provenance"). Ran on testnet with a real passkey on 2026-12-19 (two accounts: create, delegate, pay, refusal without the evaluator, revoke, refusal after revoke, withdraw). Ran on mainnet on 2026-12-20, account `CCTI7IKCYPQ6SXG56VU4DAUBJUO42NVMTMQFEMU2BPO3KD3IODI2UX4T`: deploy `9f94a70a859892c21f74fb51d75024d3586022a9079ee10692881407e338690c`, fund 5 USDC `bba3d292a5c51d95802a6c489b6b51ba3d442d99c0b226352edcdf2464fd7a3d`, delegate rule 1 `78445a1acd2305e988cbb455bfb9cd111dfb608e8430713fe830d2b5bb9318e5`, agent pays 1 USDC `511adc5a8c8771e7c46de5cf6ff7b6e1838240c374d4ea6b036f8df87d1651c7`, agent alone refused in simulation (`#4205`), revoke `b208d5ee4936246e09ed6618695aad449d28b50b45aa56d7e7e339b1507dd2c7`, payment after revoke refused in simulation (`#3000`), withdraw 4 USDC `430a1b34fe1816a9bb365a1930ee8a2b02f4c5e4100996c1531a0c6d3fb6cc6b`. Fees in stroops, in that order: 1595987, 382080, 3348095, 14204, 23682, 13696; 0.5377744 XLM in total, paid by the operator. A first create attempt timed out without reaching the network; the second one deployed |
| 7b | The same owner console with no server: the page runs the passkey prompt and talks to testnet itself, so it can be hosted as static files | `apps/site/src/owner/owner.ts` (bundled to `apps/site/owner.js`), `examples/owner-passkey/adopt.ts` | `smart-account-kit` 0.11.0, `esbuild` | create, delegate and revoke run with a real passkey (phone, cross-device) on the public site (2026-12-13); after the revoke the agent's transfer is refused by the network. The page keeps the kit's account record in IndexedDB and rebuilds it from the creation transaction when missing |
| 7c | Hosted demo service: agent, evaluator, store and escrow door as four functions, each with its own secret, so a web page can show an agent paying under a KYP verdict, and a held payment its owner approves or rejects | `apps/site/src/api/*.ts` (bundled to `apps/site/api/*.js`), `apps/site/demo-env.mjs` | `smart-account-kit` 0.11.0, `kyp-protocol`, `esbuild` | run locally against testnet: allow paid on chain, block above the cap, payment without a verdict rejected. Run on the host (2026-12-13): the same three outcomes with the probe account; on a passkey-created account, block above the cap and refusal after revoke; a paid purchase from a passkey-created account not yet observed. Held payments (2026-12-14): hold, release and refund run locally against testnet with the probe account, plus the refusals (no reviewer, a reviewer that did not deploy the account, close before release, refund before dispute, tampered verdict); run on the host the same day (hold, release with the superseding allow, dispute and refund, and the refusal of a reviewer that did not deploy the account); from a passkey-created account, one hold approved and released on 2026-12-15 (escrow `CDZQ24XYS2DGXO46TMAROHQ7ROWDJZYDVAY2KWLAGSBRJKSOKFUUKXW4`) and one rejected and refunded 2.991 of 3 USDC (escrow `CBSN2KP6GTS4VZODAVHM6ZKGKL2HZPGE6URG6DP5MKEWIO7WVWZMQYIY`) |
| 7d | Evaluator over MCP: the `kyp_check_payment` tool, a declarative level 0 policy file (payers, rails, assets with cap and review threshold, payee allow list) and the `offer.match` check for x402 offers | `apps/evaluator-mcp` | `@modelcontextprotocol/sdk` 1.32, `zod`, `kyp-protocol` | `pnpm --filter kyp-evaluator test` (42 tests, tool called through an MCP client); binds and co-signs smart account transfers (`src/stellar.ts`, `smart-account-kit`); held payments behind a storage adapter, resolved by the owner from the command line, never by an MCP tool (`src/reviews.ts`); run from an agent's wallet and from Claude Code on testnet with `pnpm demo:agent` (`examples/agent-mcp`) |
| 8 | Deployment walk-through and read-only mainnet preflight | `examples/testnet-probe/probe.ts`, `preflight-mainnet.ts` | funded testnet account | `node probe.ts setup` on testnet; preflight reads mainnet without sending anything. The full sequence ran on mainnet on 2026-12-14 (two payments settled, three refusals, funds swept back); hashes in the probe README |
| 9 | Multi-process demo harness: store, facilitator, evaluator and agent as separate processes | `examples/agent-store/launch.ts`, `demo.ts` | AgentPOS from npm, blocks 1 to 5 | `node demo.ts` and `node demo.ts --reject` on testnet |
| 10 | Fystack client: signed requests (Ed25519), withdrawal request with an idempotency key, withdrawal status, typed errors with `Retry-After` | `apps/fystack-gate/src/fystack.ts` | `node:crypto`, a Fystack API key and its private key file | used by every Fystack run on the sandbox (Stellar testnet); no unit tests of its own |
| 11 | Payment gate for a custody wallet: a process that holds the wallet credential and pays only what a valid verdict allows. Payee and amount are read from the signed verdict, the verdict hash is the idempotency key | `apps/fystack-gate` | block 1, block 10 (or any `WalletClient` with `request` and `status`) | `pnpm --filter @kyp/fystack-gate test` (15 tests). Run against the Fystack sandbox on 2026-12-17: one allow paid on Stellar testnet (tx `d594cff8…2c47`), hold, block, edited verdict and missing verdict refused. Each payment still needs a person's approval in the Fystack panel. XLM only, state in memory, no caller authentication |
| 12 | Approver for a Fystack cosigner callback: approves a Stellar payment only when a verdict covers that exact transaction | `apps/fystack-approver` | block 1, `@stellar/stellar-sdk`, `node:crypto` (RS256) | `pnpm --filter @kyp/fystack-approver test` (20 tests). Linked to a real cosigner (v0.3.1) on 2026-12-17: signed pings verified and answered. It has not decided a real payment, because that cosigner version refuses Stellar transactions when the callback is on |
| 13 | Read-only test bench: a function that questions public RPC and Horizon about contracts, an oracle price and transactions, and a page script that prints each answer and verifies a verdict in the browser | `apps/site/src/api/probe.ts`, `apps/site/src/bench/bench.ts` | `@stellar/stellar-sdk`, block 1, block 7d, `esbuild` | run on the public site on 2026-12-18: 11 of 11 checks answered as expected. Holds no key and sends no transaction |
| 14 | Paying side of KYP: a client for `kyp_check_payment` that verifies every verdict before believing it, a guard that calls the rail only on a verified allow, and helpers to describe an x402 requirement and attach the verdict | `packages/agent` | `@modelcontextprotocol/sdk`, block 1 | `pnpm --filter kyp-agent test` (108 tests); used by the wallet of `examples/agent-mcp` on testnet (12 of 12, 2026-12-22); `kypX402Fetch` guards the published AgentPOS buyer in `examples/agentpos-buyer` on testnet (18 of 18, 2026-12-26) |
| 15 | KYP on a second rail, MPP (Stellar charge): a hook for the `mppx` client that asks the evaluator before a credential exists, a `KYP-Verdict` header, and a gate for the seller that reads the transfer out of the signed transaction and requires a verdict for exactly it, once | `packages/mpp`, `examples/mpp-charge` | blocks 1 and 14, `@stellar/stellar-sdk` 15.1 or later; `mppx` and `@stellar/mpp` on the caller's side | `pnpm --filter kyp-mpp test` (116 tests); `pnpm demo:mpp` on testnet, 13 of 13 on 2026-12-22, transactions `1758cd3a5c9e15a203725c72f4bae5775e27f58a5ce931c194dadadb3cf6cd77` and `a9c6b7cafa897562b1f619618fd21b37118870d05c0af8d82bbb3c5655d39209` |
| 16 | SafePay connector for an evaluator: asks SafePay Check about a payment, verifies its signed attestation against a pinned key and the exact payee and amount, maps the answer to `payee.verify` and `intent.match`, fails closed with typed errors | `examples/safepay-evaluator/safepay.ts`, `decide.ts` | block 1, a SafePay agent key, Node 22 | `pnpm --filter kyp-safepay-evaluator-example test` (64), `pnpm check:safepay` |

## How close each block is to "install and use"

A block is **ready to install** when it is a package of its own that does not need the rest of
this repository, takes its settings as parameters, has a guide for testnet and for mainnet, has
tests that include the failure cases, and states its costs and risks. Anything short of that is
listed with what it lacks.

| Block | Level | What it lacks |
| ----- | ----- | ------------- |
| 1 Verdict: `kyp-protocol` (TypeScript) and `kyp-verify` (Python) | Ready to install: `npm install kyp-protocol` (on npm since 2026-12-22) and `pip install kyp-verify` (on PyPI since 2026-12-24) | An external review. CI packs both, installs them in an empty folder and runs them on every push. No network, so no testnet or mainnet guide applies |
| 2 Policy contract | Reusable with work | A released WASM with a verified build (SEP-55) and an external audit. It has tests, a self-review with known limits (`SECURITY.md`), and deployments on testnet and mainnet |
| 3 Facilitator gate, 4 escrow holds | Reusable with work | Its own published package: today it is a workspace package that resolves `kyp-protocol` locally. 37 tests, settings by environment variable |
| 7d Evaluator over MCP: `kyp-evaluator` | Ready to install: `npx kyp-evaluator init` (on npm since 2026-12-22) | A mainnet guide of its own. It has a command (`kyp-evaluator init`, then run), 184 tests, a record of incidents that puts an agent under watch or stops it and that it exports as a signed report (0.0.5), a declarative policy file with a cap per payment and a budget per day, and CI installs its tarball in an empty folder and starts it |
| 14 Paying side: `kyp-agent` (asks the evaluator, verifies the verdict, pays only on a verified allow; x402 helpers) | Ready to install: `npm install kyp-agent` (on npm since 2026-12-22) | Nothing for testnet; on mainnet it is as unreviewed as the protocol. 108 tests, most of them against evaluators that are absent, broken or lying, 33 of them on the fetch that guards an x402 client (`kypX402Fetch`, in 0.0.2). The wallet of `examples/agent-mcp` is built on it and runs on testnet |
| 15 KYP on MPP: `kyp-mpp` | Reusable with work | On npm since 2026-12-24 (`npm install kyp-mpp`, with `kyp-evaluator` 0.0.2). Missing: a run on mainnet. A shared store for used verdicts: the default is memory, for one process. MPP's sponsored-fee mode and Session mode: the first was not run, the second is refused. It has its own package, parameters, 116 tests with the error cases, a testnet guide, a mainnet guide and a section on costs and risks |
| 11 Fystack gate, 12 Fystack approver | Reusable with work | Published packages, and a cosigner that accepts Stellar transactions with the callback on (12). 15 and 20 tests. Sandbox only |
| 6 WebAuthn bridge | Reusable with work | Its own package. It has 30 tests (`examples/owner-passkey/test`), with a test standing in for the browser tab: delivery, order, refusal, timeout, repeated and unknown answers, unreadable bodies. It has run with real passkeys on testnet and mainnet |
| 7 passkey owner, 7b hosted console | Example only | A package, parameters instead of constants, and tests: neither has unit tests. They have run with real passkeys on testnet and mainnet, and the cost and recovery notes are below |
| 5 Inspecting signer, 10 Fystack client | Example only | A package and tests of their own. Both are small and used by every run of their demos |
| 7c Hosted demo service, 8 walk-through, 9 demo harness, 13 test bench | Example only | They are demonstrations of the blocks above, written for this repository's own site and demos |
| 16 SafePay connector | Reusable with work | Its own published package, and a run against SafePay itself recorded here: so far it is tested against a stand-in that copies the format and signature from SafePay's source. Cost to weigh before using it: SafePay spends a web search and a model call per question (USD 0.003 to 0.009 by its own measurement), judges whole cents only, and the evaluator blocks every payment while SafePay is down |

## Reusing a block

1. **Verdict (1).** Import `kyp-protocol`. `verifyVerdict` needs only the evaluator's public key; run
   the vectors in `vectors/` against any new implementation, in any language.
2. **Policy contract (2).** Install it on a context rule of an OpenZeppelin smart account with
   `{evaluator, cap_usd, oracle, oracle_asset, asset_decimals, max_price_age}`. It cannot emit events
   when it approves a payment if the hosted OpenZeppelin facilitator will settle it.
3. **Facilitator gate (3) and holds (4).** `createKypFacilitator` wraps the official x402 scheme; the
   gate is a pure function you can call from another facilitator. Holds are off unless
   `KYP_ACCEPT_ESCROW_HOLDS` is set.
4. **Inspecting signer (5).** `inspectingSigner(keypairs, passphrase, expectContract)` returns a
   `sign(xdr)` that refuses anything other than the contract call you expect.
5. **WebAuthn bridge (6).** `createWebAuthnBridge()` gives `{ webAuthn, handle }`. Pass `webAuthn` to
   `SmartAccountKit` and call `handle(req, res)` from your HTTP server; serve a page that polls
   `/webauthn/next` (see `page.html`). The relying party is `localhost`, so it works without a domain.
6. **Passkey owner (7).** `node owner.ts`, open `http://localhost:4024`. Create, delegate, revoke: one
   passkey prompt each. `KYP_OWNER=passkey node demo.ts` in `examples/agent-store` then pays from it.
   Or use the hosted console at `https://kyp-protocol.agentposhq.com/owner` (block 7b) and then
   `node adopt.ts <account> <rule id>` in `examples/owner-passkey`. A passkey belongs to the site it was
   created on, so an account made on one of the two consoles cannot be managed from the other.
   The local console also has "Take the balance back to your wallet": the passkey alone sends the
   account's USDC to the owner's wallet.

   On mainnet (real funds, unaudited contract; the owner runs it, with a cap):
   1. `node preflight-mainnet.ts` in `examples/testnet-probe` (read only).
   2. From your own wallet, send the operator the USDC the account starts with (5 by default,
      `KYP_FUND_USDC`) and enough XLM for fees (the console asks for 10). It refuses to create
      anything until both are there, and prints the operator's address.
   3. `KYP_NETWORK=mainnet KYP_ALLOW_MAINNET=yes node owner.ts`, open `http://localhost:4024`:
      create, then let the agent pay.
   4. `KYP_NETWORK=mainnet KYP_ALLOW_MAINNET=yes KYP_OWNER=passkey node probe.ts pay --local` in
      `examples/testnet-probe` pays from that account (add `--no-evaluator` to see a refusal).
   5. Revoke in the console, run step 4 again to see the network refuse the agent, then take the
      balance back. State lives in `.state.passkey.mainnet.json`, ignored by git.

   Before offering a passkey account to other people, weigh two things. Cost: the passkey is free,
   but creating the account, every owner action and the storage rent are paid in XLM by whoever
   sponsors the fees, and a passkey signature costs more to verify than a plain Stellar one, so a
   sponsor needs limits against abuse. Recovery: an owner who loses the passkey and has no second
   signer loses the account. A second passkey or a backup key has to be registered before real
   funds of third parties are involved; this console does not do it.

7. **Fystack gate (11).** `createGate({ trustedKeys, network, payer, walletId, assets, wallet })`
   returns `pay(verdict)` and `status(id)`. Give the wallet credential to this process only; the
   agent sends the verdict and nothing else. To put it in front of another custody API, write a
   `WalletClient` for it and keep the rest.
8. **Fystack approver (12).** `node src/main.ts keygen keys`, register the public key with the
   cosigner, then run it with `KYP_TRUSTED_EVALUATORS`. It stays ready for the day the cosigner
   accepts Stellar transactions with the callback on.
9. **Test bench (13).** Change the contract ids and transaction hashes at the top of `probe.ts`
   and the rows of the table in `template.html`. Keep the two lists equal.

## Steps that repeat in every deployment

1. Check verifier and WASM hashes on the target network (read only) before deploying anything.
2. Deploy the policy, then the account, then add the agent's rule signed by the owner.
3. Make one payment yourself per rule before using a hosted facilitator: the first one costs more
   than its fee cap.
4. Keep secrets in an ignored state file and scan every diff for keys before committing.
5. Mainnet only with the owner's explicit go-ahead, their own funds, and a cap.

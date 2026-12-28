# Check it yourself

Every claim this repository makes, next to the command or the link that confirms it and the
answer to expect. Nothing here asks you to take our word. Spanish: [VERIFY.es.md](VERIFY.es.md).

Last run from a fresh clone on 2026-12-28 (Windows 11, Node 24.14, pnpm 11.23): every command in
section 3 ended as written below.

## 1. On Stellar mainnet, with a browser

Real funds of the owner, 2 to 6 USDC at a time. **Neither contract is audited.**

| Claim | Open |
| ----- | ---- |
| The policy contract is deployed | [`CDV4TB…QB2F`](https://stellar.expert/explorer/public/contract/CDV4TBUAMTG62VGGDPWLDH23YNHU5RSIEMTM46XWQMO2WGOOEOLQQB2F) |
| Its code is the build this repository deploys on testnet | on that page, the WASM hash is `1bb675ac96a52f51cf9894d95357194b49c7443fa3c34496e906cd1dd11d65fd`, the constant `POLICY_WASM_HASH` in `examples/testnet-probe/probe.ts` |
| A smart account with a rule capped at 5 USD | [`CCWQOV…47TD`](https://stellar.expert/explorer/public/contract/CCWQOVMC64DN742I3UQQWBWUSA4MTWSAAIU2PCVWP2ECOI6JLYO647TD) |
| 1 USDC paid with a verdict (2026-12-14) | [`75261be7…65d1e8`](https://stellar.expert/explorer/public/tx/75261be74d10a80eee3ecf641eb69675776e05012bd58d2f2f817a60d565d1e8) |
| 1 USDC paid through the KYP x402 facilitator (2026-12-14) | [`985349bf…9e0a80`](https://stellar.expert/explorer/public/tx/985349bf758baf7371f78cebfe9baa651db8f1f2cf87640551d3dc663c9e0a80) |
| The remaining 4 USDC went back to the owner | [`d3bec727…f6bdc2`](https://stellar.expert/explorer/public/tx/d3bec72731b7a703ed402dd936077ffea9ecd8f0c8680a3d74f1f46bd6f6bdc2) |
| An account created with a passkey (2026-12-20) | [`CCTI7I…UX4T`](https://stellar.expert/explorer/public/contract/CCTI7IKCYPQ6SXG56VU4DAUBJUO42NVMTMQFEMU2BPO3KD3IODI2UX4T), deployed in [`9f94a70a…690c`](https://stellar.expert/explorer/public/tx/9f94a70a859892c21f74fb51d75024d3586022a9079ee10692881407e338690c) |
| The passkey delegated one rule to the agent | [`78445a1a…18e5`](https://stellar.expert/explorer/public/tx/78445a1acd2305e988cbb455bfb9cd111dfb608e8430713fe830d2b5bb9318e5) |
| The agent paid 1 USDC under that rule | [`511adc5a…51c7`](https://stellar.expert/explorer/public/tx/511adc5a8c8771e7c46de5cf6ff7b6e1838240c374d4ea6b036f8df87d1651c7) |
| The passkey revoked the rule | [`b208d5ee…d2c7`](https://stellar.expert/explorer/public/tx/b208d5ee4936246e09ed6618695aad449d28b50b45aa56d7e7e339b1507dd2c7) |
| The passkey took the remaining 4 USDC back | [`430a1b34…cc6b`](https://stellar.expert/explorer/public/tx/430a1b34fe1816a9bb365a1930ee8a2b02f4c5e4100996c1531a0c6d3fb6cc6b) |
| A purchase of 1 USDC at the public AgentPOS demo store, guarded by `kypX402Fetch` (2026-12-26; AgentPOS is by the same team) | [`ae9d8a79…a303`](https://stellar.expert/explorer/public/tx/ae9d8a795b319bb8f3ad06aebb806acd9985f0dec3ade190f334a42fd6e7a303) |
| The daily ceiling contract is deployed (2026-12-28) | [`CDCFQM…FKLF`](https://stellar.expert/explorer/public/contract/CDCFQMCKVOZ4UEUJTM7EPUJZWS2HUVNXAZZZBRCPLTGJVKYDLSAPFKLF), deployed in [`c8309190…ca8a`](https://stellar.expert/explorer/public/tx/c830919025d533db8dc28b53e6452c81d1fd078c8a9d46df12a0fc4a5a00ca8a) |
| Its code is the build this repository deploys on testnet | on that page, the WASM hash is `ecbf676af3e27193a7d41a9c1943d80f43a8497b245cc398cbbd08160f34975e`, the constant `DAILY_LIMIT_WASM_HASH` in `examples/testnet-probe/probe.ts`; uploaded in [`db6f2d98…dcb8`](https://stellar.expert/explorer/public/tx/db6f2d98179bde0464d46f34a4a72b5ed01784c05620595aa0ef65b545f1dcb8) |
| The owner added it to the USDC rule with a ceiling of 1 USDC per rolling day | [`4021b0d6…2a3d`](https://stellar.expert/explorer/public/tx/4021b0d691dfc58c61f4ba4b9c33136889b2c8cf655747eff7054584d4462a3d) |
| 1 USDC paid under that ceiling | [`c5839fea…97ed`](https://stellar.expert/explorer/public/tx/c5839feab0dfb8377dcd7ce467874d11bbaad41614f1ecfcd9f1e4e0c6a497ed) |
| The 1 USDC the network would not let through went back to the owner | [`e4a0e79a…69ef`](https://stellar.expert/explorer/public/tx/e4a0e79aff2db2e6c1888564737fc9f7090f4485ef02d474afb53123ffd669ef) |

The refusals of those runs (above the cap `#4211`, without the evaluator `#4205`, after the revoke
`#3000`, over the day's ceiling `#3221`, the same payment twice `KYP_REPLAYED`) were stopped before reaching the ledger, so there
is no transaction to open. The same refusals happen in front of you on testnet in section 3,
steps 3, 4, 7 and 10 of `pnpm demo`.

## 2. Published packages, with one command each

```bash
npm view kyp-protocol version     # 0.0.3   the verdict: issuer and verifier
npm view kyp-agent version        # 0.0.2   the paying side
npm view kyp-mpp version          # 0.0.2   KYP on MPP
npm view kyp-evaluator version    # 0.0.6   the evaluator as a command
pip index versions kyp-verify     # 0.0.4   the Python verifier
```

`npx kyp-evaluator init` in an empty folder writes a policy file and a key, and prints how to
start it. CI packs each package, installs it in an empty folder and runs it on every push.

## 3. From a fresh clone, with no keys and no accounts

Node 22.18 or newer, pnpm and a network connection. The demos create throwaway testnet accounts
and print an explorer link for every payment that settles.

```bash
git clone https://github.com/NovaCorpAI/kyp-protocol.git
cd kyp-protocol
pnpm install
```

| Claim | Command | It ends with |
| ----- | ------- | ------------ |
| The network refuses a payment the evaluator did not sign, one above the cap and one above the day's ceiling; a store refuses a missing, foreign or repeated verdict | `pnpm demo` (about 2 minutes, testnet) | `10 of 10 steps did what KYP says they do.` |
| An agent is allowed, held, approved, rejected, fooled, watched and stopped | `pnpm demo:agent` (about 2 minutes, testnet) | `21 of 21 checks did what KYP says they do` |
| The same verdict works on a second rail, MPP | `pnpm demo:mpp` (testnet) | `18 of 18 checks passed` |
| KYP guards a buyer it did not write, the published AgentPOS buyer (same team) | `pnpm demo:agentpos` (testnet) | `18 of 18 checks passed` |
| 1,329 tests, none failing, none skipped | `pnpm test` | every package reports its tests passed: 628, 262, 116, 108, 64, 37, 31, 30, 20, 18 and 15 |
| The code typechecks | `pnpm typecheck` | no errors |
| 25 ways a store lies or an agent is talked into paying, none ends in a payment | `pnpm attacks` (no network) | `25 of 25 attacks answered as the owner's rules say; 3 of 3 honest payments went through` |
| The TypeScript verifier passes the 205 conformance vectors | `pnpm conformance` | `205 of 205 vectors pass (reference verifier)` |
| The Python verifier passes the same 205 (Python 3 and `pip install cryptography`) | `pnpm conformance:python` | `205 of 205 vectors pass (python …kyp_verify.py)` |
| An evaluator of your own is one file | `pnpm check:evaluator` | `the custom evaluator answers as KYP says` |
| A level 2 evaluator that asks SafePay fails closed (against a local stand-in) | `pnpm check:safepay` (no network) | `the SafePay evaluator answers as KYP says` |

## 4. With one more tool or more time

| Claim | Command | Needs |
| ----- | ------- | ----- |
| The Rust verifier passes the 205 vectors | `cargo build --release --manifest-path implementations/rust/Cargo.toml`, then `pnpm conformance:rust` | a Rust toolchain |
| The three verifiers agree on random verdicts | `pnpm cross:python --count 5000`, `pnpm cross:rust --count 5000` | Python; Rust |
| The contracts' unit tests: 28 and 26 | `cargo test -p kyp-policy -p kyp-daily-limit` | a Rust toolchain |
| Mutation score 94.6% of the protocol package | `pnpm mutation` | about three minutes |
| 99.7% of its lines covered | `pnpm coverage` | nothing else |
| 8,000 requests, every verdict verified, none wrong; 429 with `Retry-After` over the limit | `pnpm load` | nothing else |
| Two catalogs of Impulsa stores (same team) bought through KYP on testnet | `pnpm demo:impulsa` | those two stores being online |

Without installing Rust or Python: the
[CI runs](https://github.com/NovaCorpAI/kyp-protocol/actions) of every push build the Rust
verifier, run the vectors against the three implementations, compare them on 5,000 random
verdicts and run the contracts' tests. Open the latest run on `main`.

## 5. On the live site, with buttons

| Claim | Open |
| ----- | ---- |
| A signed verdict is checked in your browser by the published verifier, and eight ways of cheating with it are each refused with their code | [kyp-protocol.agentposhq.com/try](https://kyp-protocol.agentposhq.com/try) |
| Each connected piece answers from the public network | the buttons on [/integrations](https://kyp-protocol.agentposhq.com/integrations) |
| A passkey creates an account on testnet, delegates one rule and revokes it | [/owner](https://kyp-protocol.agentposhq.com/owner) |

## 6. What you cannot confirm from outside

These ran, and are described where they ran, but they need a key or an account that is not in
this repository. We say so instead of asking you to believe them.

- Held payments through a Trustless Work escrow and the hosted OpenZeppelin facilitator: an API
  key each. The escrows named in `docs/BUILDING-BLOCKS.md` are on testnet and can be opened.
- The Fystack wallet paying through KYP: a Fystack sandbox account. One payment on testnet,
  `d594cff8…2c47`, in `examples/fystack-pay`.
- The level 2 evaluator against SafePay itself (2026-12-26): a SafePay agent key. Section 3 runs
  it against a stand-in that copies SafePay's format and signature.
- `pnpm demo:agent --claude`: an installed Claude Code. Without the flag the same scenes run with
  a scripted agent.
- The 200,000 random verdicts of 2026-12-27: repeat them with `--count 200000`.

## 7. What was built when

```bash
git log --date=iso --reverse | head            # first commit: 2026-12-01
git log --oneline --until="2026-12-14T13:00:00-03:00" | wc -l    # 15 commits before the period
git log --oneline --since="2026-12-14T13:00:00-03:00" | wc -l    # the rest
```

The README lists what each group contains under "What was built when".

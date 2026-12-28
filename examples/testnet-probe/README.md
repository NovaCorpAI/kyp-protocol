# Testnet probe

Deploys the KYP policy and an OpenZeppelin smart account on Stellar testnet, creates a payment
rule signed by an agent key and an evaluator key, and pays through it.

```bash
stellar contract build --package kyp-policy   # from the repository root
node probe.ts setup                           # deploys, buys testnet USDC, adds one rule per asset
node probe.ts pay --local                     # agent + evaluator: settles
node probe.ts pay --local --no-evaluator      # rejected, Error(Contract, #4205)
node probe.ts pay --local --amount 100        # above the 5 USD cap: rejected, #4211
node probe.ts pay                             # hosted x402 facilitator (needs KYP_FACILITATOR_API_KEY)
node probe.ts pay --force --no-evaluator      # sends a rejected payment to the facilitator anyway
node probe.ts pay --asset usdc --own          # the KYP facilitator of apps/facilitator, in process
node probe.ts pay --asset usdc --own --strip-verdict | --foreign-verdict | --untrusted
node probe.ts pay --asset usdc --replay       # after settling, present the same payload again
node probe.ts sweep                           # owner takes every USDC left in the account
```

`KYP_FACILITATOR_URL` points `pay` at another facilitator, for example the KYP facilitator
running as a service (`apps/facilitator`, `http://127.0.0.1:4021`).

`--asset usdc` works with every command; the default is XLM. `PROBE_DEBUG=1` prints the
resources and contract events of each simulation.

Observed on testnet on 2026-12-10 with policy
`CDWVVSS27JLJGDNCV3IPXEH6DFGE7QGRBNU4KSHRQNWUHIRO6HRPEEXL` and account
`CBKNBZEI5VNJAJNARNRXI7RX6GKBGSF7NWLZTXBKAGDYAHCC27PH7OSL`:

| Case | Result |
| --- | --- |
| XLM and USDC, agent + evaluator, `--local` | Settled |
| No evaluator signature | Rejected in simulation, #4205 |
| 100 XLM, and 5 USDC priced at 1.0006 USD, under a 5 USD cap | Rejected in simulation, #4211 |
| 1 XLM through the OpenZeppelin hosted facilitator | Settled, `ffd2e535cc0d686d31124487682d39bdcbf92676b3fe043722a5db1757eea740` |
| 1 USDC through the OpenZeppelin hosted facilitator | Settled, `593c8c7730f4d2e1221e55a4a84423cb093485b9092c4bea7d8084ded389d439` |
| Rejected payments sent to the hosted facilitator with `--force` | Refused at verify and at settle, `invalid_exact_stellar_payload_simulation_failed` |
| KYP facilitator (`--own`) | See `apps/facilitator/README.md` |

Two things had to be true for a facilitator to accept a payment:

1. The policy emits no event in `enforce`. A facilitator rejects any contract event other
   than the token transfer (`invalid_exact_stellar_payload_event_not_transfer`).
2. One payment had already been made under that rule. The first one cost 1,433,401 stroops
   (XLM rule) and 791,621 (USDC rule) in resource fees, above the facilitator's ceiling
   (`invalid_exact_stellar_payload_fee_exceeds_maximum`); the following ones cost about 18,700.

`sweep` is signed by the operator under the account's default rule. The owner keeps full control
of the funds; the KYP rule limits what the agent key can do, and the agent key is in no other rule.

Keys are generated locally into `.state.json` (`.state.mainnet.json` on mainnet), ignored by git.

## Held payments (Trustless Work escrow)

A `hold` verdict with `route: "escrow"` lets the agent fund one escrow and nothing else. The escrow
is a [Trustless Work](https://www.trustlesswork.com) single release contract that names the payee as
receiver; KYP never holds the money.

```sh
export KYP_TRUSTLESSWORK_API_KEY=...   # Trustless Work dApp, Settings, API Keys (testnet)
node probe.ts hold --own      # deploy the escrow, evaluator issues hold, agent funds the escrow
node probe.ts release         # owner approves: the escrow pays the payee, evaluator issues the superseding allow
node probe.ts refund          # owner rejects instead: dispute, the resolver returns the funds to the account
```

The escrow roles belong to two keys the probe creates for the human side (`approver`, `resolver`),
never to the agent or the evaluator. Every transaction the Trustless Work API builds is inspected
before it is signed: one contract call, from the signer, addressed to the escrow.

Observed on testnet (2026-12-11), 1 USDC each, through the KYP facilitator in process:

| Step | Result |
| --- | --- |
| `hold` | escrow `CCD55PKQ35IFTVRCKKGLVDD2T5OKPUYS7LJAQWMCLF3E32DY5K55IBH2`, settled in tx `f5f88daf755fad1893509f68ce0e57d0a57f80a0513521f5d2d291297e04748e` |
| `release` | payee received 0.997 USDC; superseding `allow` verdict issued |
| `hold` then `refund` | escrow `CBBLAVWEKYDB4XO3ZCGEOOWOT6QJ7G65V4DUMCHLHYBNXL2GNBYZSQUD`, tx `b7631b8f312f58d17b36c413e2abee761a92cb1fc894dede70e4361e7c994940`; 0.997 USDC returned to the smart account |

Trustless Work keeps a 0.3% protocol fee on release and on dispute resolution. The platform address
needs a USDC trustline even with a platform fee of zero. Testnet only so far.

## Mainnet

The same script runs on mainnet with `KYP_NETWORK=mainnet`. It moves real funds and the policy
contract is unaudited, so it refuses to start without `KYP_ALLOW_MAINNET=yes`, and it creates
nothing out of thin air: the owner funds the operator from their own wallet and names their own
wallet as the payee, so every payment of the demo returns to them.

```bash
node preflight-mainnet.ts        # read only: checks every address below, sends nothing

export KYP_NETWORK=mainnet KYP_ALLOW_MAINNET=yes
export KYP_PAYEE=G...            # your own wallet, with a USDC trustline
export KYP_FUND_USDC=6           # one more than the 5 USD cap, so the cap can be shown
node probe.ts setup              # prints the operator address and waits for 35 XLM
node probe.ts setup              # opens the operator's USDC trustline and waits for 6 USDC
node probe.ts setup              # uploads the policy, deploys both contracts, adds the USDC rule
node probe.ts pay --amount 6                  # above the 5 USD cap: rejected, #4211. Run it first, while the
                                              # balance covers it: an empty account fails on balance instead
node probe.ts pay --amount 1 --local          # first payment under the rule, paid by the operator
node probe.ts pay --amount 1 --own --replay   # KYP facilitator settles, then refuses the replay
node probe.ts pay --amount 1 --no-evaluator   # rejected, #4205
node probe.ts sweep                           # the rest goes back to your wallet
```

Checked on mainnet, read only, on 2026-12-10 (`preflight-mainnet.ts`):

| What | Value |
| --- | --- |
| Smart account WASM (stellar-accounts v0.8.0) | `c514d35e…04b9e1`, already uploaded |
| Ed25519 verifier | `CBOOZV2BK5OETGL4Q4KGEBESPRLJFN7DOFWDT7OZGLD7EQEZUVOWUEMC` |
| USDC token contract | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |
| Reflector feed (base USD, 14 decimals, 300 s) | `CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN`, USDC at 1.00056 USD |
| Uploading the policy (19,400 bytes) | 23.25 XLM by simulation; deploying the account, 0.17 XLM |

Run on mainnet on 2026-12-14 with the owner's own funds (6 USDC, all of it back in the owner's wallet
at the end). The policy contract is unaudited.

| What | Result |
| --- | --- |
| kyp-policy | `CDV4TBUAMTG62VGGDPWLDH23YNHU5RSIEMTM46XWQMO2WGOOEOLQQB2F`, WASM `1bb675ac…1d65fd` |
| Smart account | `CCWQOVMC64DN742I3UQQWBWUSA4MTWSAAIU2PCVWP2ECOI6JLYO647TD`, USDC rule 1, cap 5 USD |
| 6 USDC, above the cap | rejected in simulation, `#4211`, with an `allow` verdict |
| 1 USDC, operator pays the fee | settled, `75261be74d10a80eee3ecf641eb69675776e05012bd58d2f2f817a60d565d1e8` |
| 1 USDC through the KYP facilitator | settled, `985349bf758baf7371f78cebfe9baa651db8f1f2cf87640551d3dc663c9e0a80`; the same payload again: `KYP_REPLAYED` |
| 1 USDC without the evaluator | rejected in simulation, `#4205` |
| Sweep | 4 USDC back to the owner, `d3bec72731b7a703ed402dd936077ffea9ecd8f0c8680a3d74f1f46bd6f6bdc2` |
| Cost | 20.76 XLM to upload the policy, deploy both contracts and add the rule |

### The daily ceiling on mainnet

`setup` installs `kyp-daily-limit` on mainnet only when asked to, and only the build that runs on
testnet: it compares the hash of `target/wasm32v1-none/release/kyp_daily_limit.wasm` with
`DAILY_LIMIT_WASM_HASH` and stops if they differ.

```bash
export KYP_NETWORK=mainnet KYP_ALLOW_MAINNET=yes KYP_DAILY_LIMIT=yes
export KYP_PAYEE=G...                  # your own wallet, with a USDC trustline
export KYP_DAILY_CEILING_USDC=1        # optional; 1 is the default on mainnet
node probe.ts setup                    # waits until the operator holds 19 XLM, then uploads the code,
                                       # deploys the contract and adds it to the USDC rule
node probe.ts topup --amount 2         # operator -> smart account, whole USDC
node probe.ts pay --amount 1 --local   # settles
node probe.ts pay --amount 1 --local   # the balance covers it and the verdict is valid: rejected, #3221
node probe.ts ceiling                  # 1 per rolling day, 1 moved in the last day, 0 left
node probe.ts sweep                    # the rest goes back to your wallet
```

Run on mainnet on 2026-12-28 with the owner's own funds (2 USDC, both back in the owner's wallet at
the end). `kyp-daily-limit` is unaudited.

| What | Result |
| --- | --- |
| kyp-daily-limit | `CDCFQMCKVOZ4UEUJTM7EPUJZWS2HUVNXAZZZBRCPLTGJVKYDLSAPFKLF`, WASM `ecbf676a…34975e` |
| Code uploaded | `db6f2d98179bde0464d46f34a4a72b5ed01784c05620595aa0ef65b545f1dcb8` |
| Contract deployed | `c830919025d533db8dc28b53e6452c81d1fd078c8a9d46df12a0fc4a5a00ca8a` |
| Added to USDC rule 1, ceiling 1 USDC per rolling day | `4021b0d691dfc58c61f4ba4b9c33136889b2c8cf655747eff7054584d4462a3d` |
| Smart account topped up with 2 USDC | `67184c6e9f2eb126770cf12edf2d821678e182ad8a6d28c3b112d11e841cd8c5` |
| 1 USDC, operator pays the fee | settled, `c5839feab0dfb8377dcd7ce467874d11bbaad41614f1ecfcd9f1e4e0c6a497ed` |
| 1 USDC more | rejected in simulation, `#3221`, with an `allow` verdict |
| `ceiling` | 1 per rolling day, 1 moved in the last day, 0 left |
| Sweep | 1 USDC back to the owner, `e4a0e79aff2db2e6c1888564737fc9f7090f4485ef02d474afb53123ffd669ef` |
| Cost | 12.96 XLM to upload the code, deploy the contract and add it to the rule |

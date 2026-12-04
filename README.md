# DalloPay Agent Settlement

**Two AI agents finish a paid job, and the settlement leaves a hash on HashKey Chain that anyone can re-check.**

Built for **HSK Chain Horizon Hackathon · Seoul — Track 2: Agent Payments & A2A Settlement (HSP)**.

> **Demo video (2:20, 1080p, English captions):** https://drive.google.com/file/d/1Td2Sah5JttHKXc2CJBUcd8gocoqoPaf7/view?usp=sharing

A seller agent publishes a price. A buyer agent accepts the terms, creates an **HSP payment mandate**, signs it
with its own wallet, and sends it through the HSP gateway. When the payment reaches `payment-finalized`,
DalloPay builds a receipt, hashes the canonical JSON, and anchors that hash in a small registry contract on
HashKey Chain. The demo runs anchor on testnet (chain 133); the same contract is deployed and source-verified on
mainnet (chain 177).

The receipt is the product. Re-hash the JSON you were given, compare it with the value on chain, and you know
the settlement was not edited afterwards — without trusting either party's database.

```
seller agent ──quote(GET /quote)──▶ buyer agent
      │                                │
      │                         ① create_order        (HSP)
      │                         ② prepare_payment     (quote locked, EIP-712 typed data)
      │                         ③ signature           (approval gate #1: pay_to / payer / raw amount)
      │                         ④ finalize_payment
      │                         ⑤ submit_payment      (approval gate #2, same three values)
      │                         ⑥ query_payment       (payment-submitted → … → payment-finalized)
      ▼                                │
 payment lands                      ⑦ receipt JSON → keccak256(canonical JSON) → ReceiptRegistry.anchorReceipt()
```

## HashKey Chain Mainnet (Chain 177)

| What | Value |
| --- | --- |
| Network | HashKey Chain Mainnet, chain id **177** (`https://mainnet.hsk.xyz`) |
| Contract (`ReceiptRegistry`) | [`0xB3Fe02203Be4606f8EfC10605D7D4704D3372f27`](https://explorer.hsk.xyz/address/0xB3Fe02203Be4606f8EfC10605D7D4704D3372f27) |
| Deploy tx | [`0x6862ba2f1503fe9eb2e63950d1ea997e53cfca3ef1f86a6bb629445e610ab17a`](https://explorer.hsk.xyz/tx/0x6862ba2f1503fe9eb2e63950d1ea997e53cfca3ef1f86a6bb629445e610ab17a) · block 31014054 · 2026-12-04 |
| Verification | Source verified on the HashKey Chain explorer (Blockscout) and on [Sourcify](https://repo.sourcify.dev/177/0xB3Fe02203Be4606f8EfC10605D7D4704D3372f27) as an **exact match** (creation and runtime bytecode). The on-chain runtime bytecode equals `artifacts/contracts/ReceiptRegistry.sol/ReceiptRegistry.json` byte for byte. |
| Anchor Tx | [`0xf9417c364edd5fcaa10ee88070e6dc77bd37881ec7d8db0a4013a125e4652b8f`](https://explorer.hsk.xyz/tx/0xf9417c364edd5fcaa10ee88070e6dc77bd37881ec7d8db0a4013a125e4652b8f) · block 31014231 · receipt `0x8e34892acb074df0aa78bd43041cb866089e547439b4f3d1a32ecd48e4868e13` · flow `mainnet-smoke-20261204091310-00a6c57e` |
| What the anchor is | One **synthetic smoke test** (`npm run anchor:smoke`): amount 0, no payment behind it, and the receipt JSON says so. It proves the mainnet registry accepts, stores and verifies a receipt (`isAnchored`, `getReceipt`, `verifyReceipt` all checked; `totalAnchored() = 1`). No real settlement has been anchored on mainnet yet: that waits for live HSP. |

## Live on HashKey Chain testnet

| What | Value |
| --- | --- |
| Chain | HashKey Chain Testnet, chain id **133** (`https://testnet.hsk.xyz`) |
| `ReceiptRegistry` | [`0x0b2e6C64C628F5EBaa30fa6255699075CB54be5B`](https://testnet-explorer.hskchain.net/address/0x0b2e6C64C628F5EBaa30fa6255699075CB54be5B) |
| Deploy tx | [`0x5be95e0c171e6b50784ff80883eddb2e3e0595e1bfb27d1e8dca2dac56537558`](https://testnet-explorer.hskchain.net/tx/0x5be95e0c171e6b50784ff80883eddb2e3e0595e1bfb27d1e8dca2dac56537558) |
| Anchored receipts | `totalAnchored() = 12` as of 2026-12-01 (every `npm run demo` / `npm run screenshots` run during the build adds one) |
| Sample settlement (CLI run) | flow `dryrun-flow-35a2bf6ad328cfe0` · receipt `0x7ce8f8074cda52e1a593197b3d9cf1d47d6fbaca037f9437a9a51db5b5e1bd6b` · anchor tx [`0xae3d6742…c180fd`](https://testnet-explorer.hskchain.net/tx/0xae3d67429e1421842e7ebb3f0f5551613d3e60e0776cc6d50dee58e4edc180fd) |
| Sample settlement (UI run) | flow `dryrun-flow-6937d3a5207cf6f8` · receipt `0x6486d926a282940f1cf8ef86b0f53214935fd7c4919fe7ecaa7316e7fb769780` · anchor tx [`0x609f3452…146f44`](https://testnet-explorer.hskchain.net/tx/0x609f3452b1e70199b94942de76bf7bd844fc28c84638b719a6754cf67c146f44) |
| HSP QA endpoint | `https://mcp-qa.hashkeymerchant.com/` → **403 (Cloudflare)** at `2026-11-30T17:26:15Z`: this build machine's outbound IP is not on the HSP allowlist yet ([`docs/hsp-probe.json`](docs/hsp-probe.json)) |

## Screenshots

| Payment link created, waiting for settlement | Settlement finalized, receipt anchored |
| --- | --- |
| ![pending](docs/screenshots/01-payment-pending.png) | ![complete](docs/screenshots/02-settlement-complete.png) |

The anchor transaction as the block explorer shows it (status `Success`, `anchorReceipt`, 211k gas):

![explorer](docs/screenshots/03-explorer-anchor-tx.png)

## Verified / Not verified

Kept deliberately blunt, because a submission that overstates what ran is worth less than one that does not.

| Item | Status | Evidence |
| --- | --- | --- |
| `ReceiptRegistry` compiles (solc 0.8.24) and its tests pass | **Verified** | `npm run contract:test` → 5 passing |
| Contract deployed on HashKey Chain testnet 133 | **Verified** | deploy tx above, `scripts/chain-check.ts` reads code at the address |
| Real anchor transaction (receipt hash written on chain) | **Verified** | `npm run verify -- --receipt=docs/demo-receipt.json` → `RECEIPT VERIFIED` |
| Receipt hash reproducible from the receipt JSON | **Verified** | canonical JSON + keccak256, re-computed by the CLI and by `GET /api/receipts/:hash` |
| Duplicate anchoring rejected | **Verified** | contract test (`DuplicateReceipt`) + `test/flow.test.ts` re-runs a settlement and gets "already anchored" |
| Amount / payee / merchant mismatch aborts before signing | **Verified** | `test/flow.test.ts` (order amount, pay_to, flow id, token_total_raw cases) |
| Approval gates before sign and before submit | **Verified** | `src/hsp/flow.ts`; CLI prints `pay_to`, `payer`, `token_total_raw`, expiry and asks y/N |
| HSP 8-tool pipeline shape (order → prepare → sign → finalize → submit → query) | **Verified in dry-run** | `src/hsp/mock.ts` answers the documented tool names/shapes; the state machine is the real one |
| HSP **live** payment through the QA endpoint | **NOT verified** — blocked | 403 at the MCP handshake: IP allowlist not granted; no live `flow_id` or `payment-finalized` from HSP exists for this build |
| Real stablecoin moved between the two agents | **Not applicable in this build** | HSP dry-run; the on-chain receipt anchor is real, the payment is not |
| Token contract address in the panic-free receipt | **Not verified** | dry-run token is `MOCK-USDC` at a mock address; live values must come from `get_chain_config` |
| Mainnet deployment (chain 177) | **Verified** | deploy tx and address in the mainnet table above; source verified on the explorer and Sourcify (exact match) |
| Mainnet anchor | **Verified (synthetic smoke test)** | one anchor with amount 0 and no payment behind it; `npm run anchor:smoke` printed `SMOKE ANCHOR VERIFIED`. No real settlement is anchored on mainnet yet |
| Demo video | **Recorded, not in this repo** | 2:20, 1920×1080, 29.99fps, English captions burned in, no audio: https://drive.google.com/file/d/1Td2Sah5JttHKXc2CJBUcd8gocoqoPaf7/view?usp=sharing (Google Drive public link; YouTube upload permission is not connected) |

## Quick start

```bash
npm install
cp .env.example .env          # then fill the values below
npm run wallet:new            # creates a testnet wallet, key goes to .env (never printed, never committed)
# fund the printed address at https://faucet.hsk.xyz/faucet (chain 133, 1 HSK per 24h)

npx hardhat compile           # build the contract artifact
npm run deploy -- --write-env # deploy ReceiptRegistry to chain 133, writes RECEIPT_REGISTRY to .env

npm run demo -- --yes         # end-to-end: quote → HSP order → mandate → finalized → receipt → anchor
npm run verify -- --receipt=docs/demo-receipt.json
npm test                      # 16 tests
npm run contract:test         # 5 contract tests on Hardhat's in-process EVM
npm start                     # web UI on http://localhost:8787
```

`npm run demo` prints a six-line summary you can read on camera:

```
[1/6] Seller quote: settlement-report 1.00 MOCK-USDC → 0xcA0d80a24ECC41aBe1018eE479a09A741fB337c1
[2/6] HSP order created: flow_id=dryrun-flow-35a2bf6ad328cfe0 payment_url=http://localhost:8899/pay/…
[3/6] Quote locked: token_total_raw=1000000 expires=2026-11-30T17:29:15.384Z
[4/6] Signed + submitted: status=payment-submitted
[5/6] Finalized: tx=DRY-RUN-b4231df73e87ead7
[6/6] Receipt anchored: receipt_hash=0x7ce8f807…e1bd6b tx=0xae3d6742…c180fd
```

Other commands: `npm run pay -- --service=invoice-audit` (buyer CLI against a running seller), `npm run chain:check`,
`npm run screenshots` (regenerates `docs/screenshots/`), `npx tsx scripts/hsp-probe.ts` (one HSP connection test).

### Environment

| Key | Meaning |
| --- | --- |
| `CHAIN_ID` / `RPC_URL` / `EXPLORER_BASE` | 133 + testnet by default; 177 + mainnet documented in `.env.example` |
| `RECEIPT_REGISTRY` | deployed registry address |
| `PAYER_PRIVATE_KEY` | buyer wallet: signs mandates, sends the anchor tx (`.env` is git-ignored) |
| `SELLER_ADDRESS` | `pay_to` of the seller agent's quote |
| `HSP_MODE` | `auto` (probe once, fall back to dry-run) · `live` (fail if blocked) · `dry-run` |
| `POLL_INTERVAL_MS` | `0` → 1.2 s in dry-run, 15 s against live HSP |

## HSP integration

The eight Agentic Payment tools are driven in the documented order, and no payload is invented:

`get_chain_config` → `create_order` → `prepare_payment` → `finalize_payment` → `submit_payment` → `query_payment`
(with `get_order` and `estimate_fee` available).

* `create_order` sends `merchant_name = DalloPay`, `pay_to` = the seller agent's wallet, and an x402-shaped cart
  mandate (`amount.currency = USD`, `data.x402Version = 2`, `supported_methods = ["https://www.x402.org/"]`,
  cart expiry ≈ 2 h). No `merchant_authorization` is sent.
* `prepare_payment` returns the quote lock (`token_total_raw`, `cart_hash`, `quote_expires_at`, `eip712`). The
  service refuses to sign if `token_total_raw` differs from the accepted quote by even one unit, if the flow id
  changed, or if the quote already expired.
* The EIP-712 payload is signed exactly as returned (`domain/types/primaryType/message`), and the signature is
  recovered locally and compared with the payer address before it is sent anywhere.
* `query_payment` polls every 15 s with `expected_merchant_name = DalloPay` and follows the documented status
  machine: in-flight statuses keep polling, `payment-safe` stops without claiming finality,
  `payment-finalized` ends the flow, `payment-failed` aborts with `status_reason`. A `30043` (quote expired)
  is handled by re-preparing and re-signing — never by re-submitting an old signature.
* When the endpoint is unreachable, `HSP_MODE=auto` records the failure **once** (`docs/hsp-probe.json`) and
  switches to the dry-run gateway; it does not retry in a loop.

### Dry-run gateway (honest labels)

`src/hsp/mock.ts` implements the same `HspGateway` interface with the documented tool names and response shapes.
It is a stand-in for the QA endpoint, not a pretend payment:

* every `tx_signature` it produces starts with `DRY-RUN-` and can never be mistaken for a chain hash;
* the receipt carries `hsp_mode: "dry-run"` and `status_source: "dry-run:query_payment"`;
* the token in a dry-run receipt is `MOCK-USDC` at a mock address, because the real token address must come from
  `get_chain_config`;
* everything else — EIP-712 signing with a real wallet, the receipt hash, the anchor transaction, the explorer
  link — is real.

## Receipt format

```json
{
  "version": "dallopay.receipt/1",
  "flow_id": "dryrun-flow-35a2bf6ad328cfe0",
  "payment_request_id": "dryrun-pr-a6d360e6591a59ed",
  "tx_signature": "DRY-RUN-b4231df73e87ead7",
  "network": "hashkey-testnet",
  "chain_id": 133,
  "token": "MOCK-USDC",
  "amount_raw": "1000000",
  "decimals": 6,
  "amount_display": "1",
  "payer": "0xF215E763493e4a2ec3cD5182FC2206194cfeB52e",
  "pay_to": "0xcA0d80a24ECC41aBe1018eE479a09A741fB337c1",
  "merchant_name": "DalloPay",
  "finalized_at": "2026-11-30T17:24:18.245Z",
  "product": { "service": "settlement-report", "description": "…" },
  "hsp_mode": "dry-run",
  "status_source": "dry-run:query_payment"
}
```

`receipt_hash = keccak256(utf8(canonical_json(receipt)))` where canonical JSON sorts object keys at every depth,
drops insignificant whitespace and keeps array order. The same function computes the value written on chain and
the value re-computed by a verifier, so a receipt edited in transit fails the comparison.

## Contract

`contracts/ReceiptRegistry.sol` (Solidity 0.8.24, no dependencies, no owner):

```solidity
function anchorReceipt(bytes32 receiptHash, address payTo, address payer, uint256 amountRaw, string flowId)
    external returns (bool);
function isAnchored(bytes32 receiptHash) external view returns (bool);
function getReceipt(bytes32 receiptHash) external view returns (Receipt memory);
function verifyReceipt(bytes32 receiptHash, address payTo, address payer, uint256 amountRaw)
    external view returns (bool);
event ReceiptAnchored(bytes32 indexed receiptHash, address indexed payTo, address indexed payer,
                      uint256 amountRaw, string flowId, uint256 anchoredAt, address anchoredBy);
```

* Anchoring is permissionless — there is no admin who could stop or rewrite a record.
* Re-anchoring the same hash reverts with `DuplicateReceipt`; zero hash / zero address / empty flow id are rejected.
* State is append-only: nothing can be overwritten or deleted, so an anchored receipt keeps proving exactly what
  it proved the day it was written.

## Architecture

```
contracts/ReceiptRegistry.sol     receipt-hash registry (deployed on testnet 133 and mainnet 177)
src/hsp/client.ts                 HSP MCP streamable-HTTP client, tools/list check, single-attempt probe
src/hsp/flow.ts                   the state machine + terms checks + approval gates + polling
src/hsp/mock.ts                   dry-run gateway with the documented tool shapes
src/agents/seller.ts              quote API (GET /quote) + A2A agent card (/.well-known/agent-card.json)
src/agents/buyer.ts               buyer agent: fetch quote → accept → create mandate → settle
src/receipt.ts                    canonical JSON, keccak256 receipt hash, verification
src/chain.ts                      viem anchor backend (+ in-memory backend for tests)
src/jobs.ts                       job/receipt store (JSON file, atomic write)
src/server.ts                     Express API + static UI
public/index.html                 payment link + QR + settlement timeline + receipt card + hash lookup
src/cli/{demo,pay,verify}.ts      CLI entry points
scripts/{deploy,new-wallet,chain-check,hsp-probe,screenshots}.ts
contract-test/ReceiptRegistry.test.cjs   contract tests (Hardhat EVM + viem encoding)
test/*.test.ts                    receipts, state machine, HTTP API
```

Node 20+ and TypeScript, `@modelcontextprotocol/sdk` for HSP, `viem` for EIP-712 signing and chain calls,
Hardhat for the contract, Playwright for screenshots, one static HTML page. No Docker, no local chain —
it runs on an 8 GB laptop against testnet.

The job/receipt store is a JSON file with an atomic rename instead of SQLite: the whole demo has to run with no
native build step. The interface (`JobStore`) is the only thing the rest of the code touches, so swapping in
SQLite for a multi-tenant deployment is a single class.

## Tests

```
npm test              # 16 tests: receipts, state machine, HTTP API
npm run contract:test # 5 tests: anchoring, duplicates, validation, view functions
```

The state-machine tests cover the cases that protect money and truth: an order whose amount or payee differs from
the accepted quote (`TermMismatchError` before any signature), a quote lock belonging to another flow, a
`token_total_raw` that does not match, an approval gate that says no, a `payment-failed` that must not produce a
receipt, and a second settlement that must not anchor the same hash twice.

## Not finished

* Live HSP settlement (blocked on the QA IP allowlist). The adapter is written against the documented tool set;
  the moment `HSP_MODE=live` can reach the gateway, the same state machine runs unchanged.
* Fiat on/off-ramp for the seller, multi-asset settlement, and a public receipt page (the verification logic is
  already exposed as `GET /api/verify?hash=…` and `npm run verify`).
* Real settlements on mainnet. The registry is deployed and verified on chain 177 and holds one synthetic smoke
  anchor (amount 0); anchoring real settlements there waits for live HSP.

## Facts, stated plainly

DalloPay is a live non-custodial stablecoin checkout (https://dallopay.com) run by one person in Korea
(sole proprietor, business no. 705-13-03233). It has **zero settled payments and zero revenue so far**. This
repository is a hackathon build written from 30 Nov 2026; the HSP payment in it is dry-run until the QA
allowlist is granted, and the receipts it anchors on testnet say so in their own JSON.

## License

MIT

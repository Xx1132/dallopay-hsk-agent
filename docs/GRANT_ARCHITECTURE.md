# DalloPay — Architecture for Grant Reviewers

DalloPay ([dallopay.com](https://dallopay.com)) is a non-custodial, wallet-based app for sending stablecoins and
getting paid with a payment link. This repository (`dallopay-hsk-agent`) is the public part of the code base:
an agent-to-agent settlement pipeline whose receipts are anchored on HashKey Chain. The DalloPay web app itself
runs on Cloudflare Workers, and its source is not public yet.

Every statement below carries a status. **Live** means that production runs it today. **Testnet** means that it
ran on a test network only. **Plan** means that it is not built yet. Test and sandbox results are not claims
of real-money operation.

## 1. Problem statement

Small sellers, freelancers and AI agents can be paid in stablecoins today. What they lack is a simple way to
ask for an exact amount on an exact network, to know when that payment has really arrived, and to keep a
receipt that the other side cannot quietly edit later. Most tools solve this by holding the money, which
brings custody risk, or by trusting one party's database.

DalloPay keeps the funds in the users' own wallets. A request names the recipient, the amount, the network and
the token. The server reads the chain to confirm the payment. The receipt can be checked against a hash
written on chain.

## 2. Non-custodial architecture (DalloPay web app) — Live

```
sign-in ──▶ wallet (Coinbase Developer Platform embedded wallet;      ──▶ payment link /pay/<id>
            ERC-4337 smart account on Base; Turnkey for TRON)               (recipient, amount, network, token)
                                                                                     │
payer's own wallet or exchange ──signs & sends──▶ network ──▶ DalloPay server reads the transaction on chain
                                                                (address, token, amount, finality)
                                                                                     │
                                                                              receipt for both sides
```

| Part | What it does | Status |
| --- | --- | --- |
| Keys | DalloPay's servers do not hold your wallet's private keys. A transaction is signed in your browser only after you review and approve it, so the server cannot sign on your behalf to move funds. Wallet keys are created and held by the wallet infrastructure providers (Coinbase Developer Platform; Turnkey for TRON). | Live |
| Sign-in dependency | DalloPay issues the wallet sign-in token (valid for 2 minutes), so the security of the DalloPay account and of the server key that issues those tokens affects access to the wallet. A verified way to recover a wallet without DalloPay is still missing. | Live (stated as a limit) |
| Payment links | 12 asset/network pairs, among them USDC on Base, Ethereum and Solana, and USDT on Ethereum, Solana and Tron. The server confirms the deposit by reading the network itself. USDT on Base is not supported. | Live |
| Network fees | The payer pays the network fee in the network's coin. One exception: USDT on Ethereum can pay its own network fee in USDT through an ERC-4337 paymaster. The fee is still paid, in USDT. | Live |
| Cross-chain swaps | Quotes from THORChain, Chainflip, 0x, NEAR Intents and Relay. Execution is open only for the pairs the production settings list. | Live (subset) |
| Read-only integrations (MCP) | Eight read-only tools: `get_dallopay_help`, `get_merchant_info`, `get_payment_methods`, `get_payment_status`, `get_supported_assets`, `get_supported_networks`, `get_transaction_history`, `get_wallet_balances`. They cannot create or send payments. No public directory listing yet. | Live |
| Merchant API | `POST /v1/payment-intents` and `GET /v1/payment-intents/{id}`. Today it runs in the test environment only, with a Base Sepolia test asset, and no real funds move. Live merchant escrow checkouts are disabled. | Testnet |

An ordinary payment link uses no contract of DalloPay's own: it moves the issuers' own tokens (Circle USDC, Tether
USDT) between the users' wallets, and the token addresses DalloPay accepts were compared with the issuers' published
lists. DalloPay has two contracts on mainnet, both escrows on Base, both live since 2026-12-04:

| Contract | What it does | Status |
| --- | --- | --- |
| Marketplace checkout escrow, [`0x9F99EEd84696169781FccB019572034c5AAF601b`](https://basescan.org/address/0x9F99EEd84696169781FccB019572034c5AAF601b) | Holds a buyer's USDC until the buyer confirms receipt. | Live |
| Payment-link escrow, [`0x94eC218d181148471C6b91d33F9f0Bc969A36E94`](https://basescan.org/address/0x94eC218d181148471C6b91d33F9f0Bc969A36E94) | Holds the USDC paid through an escrow payment link until it is released to the seller or refunded. | Live |

Neither escrow has been externally audited, and neither has its source verified on BaseScan yet. As of 2026-12-04,
no real payment had gone through either one.

## 3. Agent settlement and receipt verification (this repository)

Two agents settle a paid job through the HashKey Settlement Protocol (HSP). The settlement leaves a receipt
hash on HashKey Chain.

```
seller agent ──quote──▶ buyer agent
                         ① create_order (HSP)
                         ② prepare_payment      → EIP-712 typed data, quote locked
                         ③ sign                 → approval gate #1 (pay_to, payer, raw amount)
                         ④ finalize_payment
                         ⑤ submit_payment       → approval gate #2 (same three values)
                         ⑥ query_payment        → payment-finalized
                         ⑦ receipt JSON → keccak256(canonical JSON) → ReceiptRegistry.anchorReceipt()
```

### Receipt verification flow

1. The receipt is a JSON document: flow id, chain id, payer, pay_to, raw amount, timestamps.
2. It is serialised as canonical JSON (sorted keys, no whitespace). Its `keccak256` hash is the receipt hash.
3. `ReceiptRegistry.anchorReceipt(receiptHash, payTo, payer, amountRaw, flowId)` stores the hash once. Re-anchoring
   the same hash reverts with `DuplicateReceipt`. State is append-only, and there is no admin who could change a
   record.
4. Anyone holding the JSON can re-hash it and call `verifyReceipt(hash, payTo, payer, amountRaw)` or
   `getReceipt(hash)`. A match proves the document was not edited after anchoring. It does not, on its own, prove
   that a payment happened. That proof comes from the payment's own transaction.

```bash
npm run verify -- --receipt=docs/demo-receipt.json   # → RECEIPT VERIFIED
```

| Item | Status |
| --- | --- |
| `ReceiptRegistry` on HashKey Chain testnet (133): [`0x0b2e6C64C628F5EBaa30fa6255699075CB54be5B`](https://testnet-explorer.hskchain.net/address/0x0b2e6C64C628F5EBaa30fa6255699075CB54be5B) | Testnet |
| Real anchor transactions on testnet, re-verified by the CLI | Testnet |
| EIP-712 mandate signing with two approval gates, mismatch checks before signing | Testnet (HSP dry-run) |
| Live HSP payment through the QA endpoint | Blocked: the HSP IP allowlist has not been granted |
| `ReceiptRegistry` on HashKey Chain mainnet (177): [`0xB3Fe02203Be4606f8EfC10605D7D4704D3372f27`](https://explorer.hsk.xyz/address/0xB3Fe02203Be4606f8EfC10605D7D4704D3372f27), source verified (explorer and Sourcify, exact match) | Live (mainnet) |
| Mainnet anchor: one synthetic smoke test, amount 0 and no payment behind it ([tx](https://explorer.hsk.xyz/tx/0xf9417c364edd5fcaa10ee88070e6dc77bd37881ec7d8db0a4013a125e4652b8f)) | Live (mainnet, smoke test only: no real settlement yet) |

## 4. Milestone roadmap

All three milestones are **plans**. None is a commitment of dates or of third-party approval. The first step of
M1 is done: `ReceiptRegistry` was deployed on HashKey Chain mainnet and source-verified on 2026-12-04.

| Milestone | Scope | Done when |
| --- | --- | --- |
| **M1 — Mainnet receipts** | Run live HSP settlements once the allowlist is granted, and anchor their receipts on the mainnet registry (deployed and verified). | A mainnet anchor transaction for a real settlement, re-verified from its JSON. |
| **M2 — Receipts for DalloPay payment links** | When DalloPay confirms a payment link's deposit, build the same canonical receipt and anchor its hash. Publish a small open-source verifier. | A payer and a seller can each re-check a DalloPay receipt without trusting DalloPay's database. |
| **M3 — Agent payments with human approval** | Extend the read-only MCP tools to scoped actions (for example, creating a payment request) that always end in the user's own approval. Evaluate Circle's cross-chain USDC transfer (CCTP) and Arc for settlement between networks. | An agent can prepare a payment that a person approves in their own wallet. No server-held keys are added. |

## 5. Links

- Live app: <https://dallopay.com> (demo without sign-up: <https://dallopay.com/demo>)
- Trust Center: <https://dallopay.com/trust>
- This repository: <https://github.com/Xx1132/dallopay-hsk-agent>
- Demo video of this repository (2:20): see the top of [`README.md`](../README.md)

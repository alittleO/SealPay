Nomination: Confidential Payments

# SealPay

**Track: NEAR Intents — Confidential Intents | Nomination: Confidential Payments**

**[Would you release this order?](https://sealpay-bnb.vercel.app/verify#order-check)** Check two genuine payment receipts without the payer’s address and see why only one can settle invoice #1.

SealPay’s **pure-Solidity Ed25519 + RFC 6962 transparency-log light client on BNB Chain** verifies NEAR Witness signatures and receipt inclusion with **no custody pool, no trusted relayer, and no custom ZK circuits**.

A supplier can verify **2.00 USDT received for invoice #1** without asking for the customer’s treasury address. [NEAR Intents](https://docs.near-intents.org/integration/agent-api/receipts) provides the confidential balance and receipt. SealPay binds the receipt to one invoice and prevents reuse. The browser independently checks delivery on BNB Smart Chain (BSC).

**[Live Audit Console (/verify)](https://sealpay-bnb.vercel.app/verify)** · **[2-Min Demo Video](https://youtu.be/iNrR0DLVj34)** · [Public Evidence JSON](apps/web/src/data/mainnet-evidence.json) · [Verified Contracts](#verified-contracts)

## Verify in 30 seconds

1. Open [sealpay-bnb.vercel.app/verify](https://sealpay-bnb.vercel.app/verify) and click **Verify invoice #1**. No wallet, signature or gas is required. The browser verifies the archived Witness proof, reads the vault, checks both invoice events and totals the USDT delivered to the recipient. A missing response leaves the invoice unverified.
2. Compare **Expected** and **Received**. Both should show **2.00 USDT**. Check the recipient and payment reference `sealpay-v1-1-77183d93`. Click the received amount for the token transfer and the block number for the separate settlement transaction.
3. Select **View receipt** to inspect the opening, the signed checkpoint and the six sibling hashes. Try **Replay receipt**. The vault rejects it and reports the receipt as used.

For a deeper check, [run all four challenges](#reproduce-the-four-calls), open the two payroll proofs and inspect both contracts under **Mainnet evidence → Contracts**. The hardware report and sample log entry under **Network checks** describe the current service. The invoice uses its own archived checkpoint.

### What you can try

| Access | Actions |
| --- | --- |
| Public, read only | Verify the settled invoice, check three deliveries, simulate four contract calls, plan a batch and request live quotes. |
| Your wallet | Create or settle an invoice in Invoice studio. These actions spend gas and publish data. An optional signature allows a 1Click balance query. |
| Local operator | Fund a confidential balance and authorize withdrawals under a limited grant. The public planner cannot move funds. |

## Mainnet evidence

### Verified contracts

BSC chain ID 56 · Solidity 0.8.26 · Cancun · via IR · 200 optimizer runs

| Contract | BscScan | Sourcify | Gas paid |
| --- | --- | --- | --- |
| [NearLogLightClient](contracts/src/NearLogLightClient.sol) | [Address](https://bscscan.com/address/0xa2DcAA7803732DEF5F1D0e1a0A020996F68580B3) · [Deployment](https://bscscan.com/tx/0xb0ab31ecdc03e82129c7494e41829510564f6ab41296d741bce5c0dd48ccc997) | [Exact match](https://repo.sourcify.dev/56/0xa2DcAA7803732DEF5F1D0e1a0A020996F68580B3) | 0.0001040025 BNB |
| [ConfidentialInvoiceVault](contracts/src/ConfidentialInvoiceVault.sol) | [Address](https://bscscan.com/address/0x8FFEe73Ec16B6CCf28e452c9F91A46e06997B7Da) · [Deployment](https://bscscan.com/tx/0x25f0daf634bfb1c41705150bdf11184e84050c8aeebc507e230d203a2bb9876e) | [Exact match](https://repo.sourcify.dev/56/0x8FFEe73Ec16B6CCf28e452c9F91A46e06997B7Da) | 0.000166277 BNB |

The dedicated owner account was activated through 1Click with [0.05 USDT on BSC](https://bscscan.com/tx/0x8c3c2a610b451735f615849cef426efb3bd96360c94da837aa66ac331b029bc6) and [delivery on NEAR](https://nearblocks.io/txns/FGEoYR8zWZfLK6tq6hDqR6W2xWgRj4zVcLg4nS4hpAxn). This initial exchange is separate from the payment demonstration.

### Mainnet payments

<!-- mainnet-progress:start -->
| Payment milestone | Public result |
| --- | --- |
| Agent creation and initial grant | [Policy storage on NEAR](https://nearblocks.io/txns/3udzsvjsPC5GSqsoKEhSByHvYYPTZBX7uiX8ZB1aahQ7) · 0.01707 NEAR attached, sponsored gas. The service reported the first grant installed and the policy synced. |
| One confidential deposit | [8.00 USDT deposited](https://bscscan.com/tx/0x849075d7f32c7e5bcae906b045631014b4c9193fa5f53add47a1fc57734e7745) · BSC block 142407727 |
| Invoice #1 | [Merchant created invoice](https://bscscan.com/tx/0x0a832a81ae7525e80d27df2e9ad6918f0cbfc9ef1e6b5984a3af08ab6c84cae4) · [2.00 USDT delivered](https://bscscan.com/tx/0xab15c96b99696d6a14261731099a0b5854c51300660abbdd3f207f7e02a18125) · [Settled at block 142409365](https://bscscan.com/tx/0xaf546e3a8630e8ad24cc30fe53057e844a2b3335c744a209d66a37f161e631cb) |
| Payroll | [Alice received 2.13 USDT](https://bscscan.com/tx/0x3e42839844026c4f363a40ab352340b9e690cb0fd58cd377b4168c055267305c) · [Bob received 2.60 USDT](https://bscscan.com/tx/0x8c8a50b3ad7f506433c1c407f04a83c6b106a264c3958bd7a5c8267214b120a4) |
| Read-only challenges | 4/4 rejected on BSC mainnet · see [the four calls](#reproduce-the-four-calls) |

All three payments returned `PROVEN`. The [public evidence file](apps/web/src/data/mainnet-evidence.json) contains each receipt, the signed Witness checkpoint and the RFC 6962 proof. The three recipients are demo accounts controlled by the operator. Publishing the funding and payout hashes together deliberately links them.

| Receipt | Created (UTC, 2026-12-30) | Log index | Checkpoint size | Proof siblings | BSC block |
| --- | --- | ---: | ---: | ---: | ---: |
| Invoice #1 | 17:38:35.895 | 24065 | 24066 | 6 | 142409080 |
| Alice | 17:48:53.064 | 24076 | 24077 | 7 | 142410450 |
| Bob | 17:52:28.748 | 24085 | 24086 | 8 | 142410932 |

The operator waited 140 seconds before initiating the first payroll transfer and 168 seconds after its confirmation before initiating the second. Processing time is included in the gap between receipt timestamps. Only invoice #1 was settled in the vault. For each payroll entry the browser verifies log inclusion and the destination USDT transfer separately.

### Reproduce the four calls

Run `pnpm build` and `pnpm test:mainnet` or open `/verify` and click the four buttons under **Adversarial tests**. Each test first checks the authentic proof with `auditReceiptForInvoice` on chain 56. A network error or an unrecognized revert fails the test. Read-only `eth_call` requests produce no transaction hash and spend no gas.

| Action | Observed revert | Independent check |
| --- | --- | --- |
| Replay receipt | `InvoiceAlreadySettled(1)` | The vault reports `usedReceipts(nullifier) == true`. |
| Tamper amount | `InvalidMerkleProof` | The modified leaf produces a different root. |
| Replace recipient | `InvalidMerkleProof` | The computed root differs from the signed root. |
| Disable privacy | `InvalidMerkleProof` | The commitment changes before the privacy flag is evaluated. |

The vault verifies inclusion before reading the individual payment fields. Each mutation therefore reaches the same proof check. The console displays both decoded roots for comparison. These three tests exercise commitment integrity. They do not independently exercise three later business rules.

<!-- mainnet-progress:end -->

## Trace the three NEAR withdrawals

Open **Mainnet evidence → Payments → NEAR withdrawals** in `/verify`. Each NEAR bridge event carries an `origin_nonce`. The corresponding BSC bridge log contains the same number in its third topic. The recipient, token and amount match the USDT transfer in that transaction.

| Payment | NEAR withdrawal | Bridge origin nonce | BSC delivery |
| --- | --- | ---: | ---: |
| Invoice #1 | [H4RC2tL…qXbDt](https://nearblocks.io/txns/H4RC2tLmqCcTz9Pfos9A6ADnsp1LzCtXysKZoWAqXbDt) | 1425224 | [2.00 USDT](https://bscscan.com/tx/0xab15c96b99696d6a14261731099a0b5854c51300660abbdd3f207f7e02a18125#eventlog) |
| Alice | [3MHpQQv…adnn3](https://nearblocks.io/txns/3MHpQQveVzTQgxmCuFuJjckcB9HCzUF1oYF77RVadnn3) | 1425326 | [2.13 USDT](https://bscscan.com/tx/0x3e42839844026c4f363a40ab352340b9e690cb0fd58cd377b4168c055267305c#eventlog) |
| Bob | [6GjY3py…UCHC1](https://nearblocks.io/txns/6GjY3pyCPNFZK83zJy89zcDFnNwH4PjwZ6xCw7MUCHC1) | 1425358 | [2.60 USDT](https://bscscan.com/tx/0x8c8a50b3ad7f506433c1c407f04a83c6b106a264c3958bd7a5c8267214b120a4#eventlog) |

The three `ft_withdraw` events identify **three distinct withdrawal accounts**. Each sent funds through Omni Bridge. These records show neither the upstream source of the USDT nor how often each account was used. The same BSC token sender paid all three recipients, and only 24 minutes and 3 seconds elapsed between the deposit and the final BSC payout. Amounts, recipients and timing can still link these payments.

The [cross-chain index](apps/web/src/data/near-withdrawals.json) is separate from the signed receipts. Run `node --import tsx scripts/check-withdrawals.mjs` to [compare both chains](scripts/check-withdrawals.mjs) using public read endpoints. In the console, **Confirmed** means the BSC transaction succeeded and reached at least three confirmations. **Unverified** means the browser could not establish that status. Select **Run checks** to retry.

## How a receipt becomes a settlement

```mermaid
flowchart LR
  M[Merchant] -->|Terms digest, amount, recipient| V[BSC invoice vault]
  V -->|Unique reference| P[Payer]
  P -->|One deposit| S[NEAR confidential balance]
  O[Owner] -->|Policy and scoped grant| A[Attested agent]
  A -->|Exact output and reference| S
  S -->|BSC USDT| R[Recipient]
  A -->|Receipt opening and terms| C[Proof builder]
  W[Witness log] -->|Signed checkpoint and tiles| C
  C -->|Receipt and inclusion path| V
  V -->|Verify checkpoint and root| L[NearLogLightClient]
  V -->|Consume receipt once| E[InvoiceSettled]
```

- **Invoice studio** creates an invoice with a public recipient and exact output. The invoice reference binds the payment to the intended invoice. Each new browser reference has a random salt. Download the private opening before leaving the page. Under **Verify & settle**, click **Load invoice #1** to try the public example or paste a receipt. Select **Verify proof**. Without an ID this checks log inclusion only. With an ID it also compares the exact-output terms against the public invoice locally and identifies a previously settled receipt. Use the mainnet demo for the independent delivery check.
- **Payment agent** uses one dedicated NEAR owner. The SDK checks the signed policy commitment and initial grant. The operator checks TLS key binding against a fresh attestation before sending credentials. A sponsor covers delegated gas. Any attached NEAR storage payment is a separate cost.
- **Receipt verification** hashes the exact terms bytes and validates the audit opening. The log leaf is `SHA256(0x00 || SHA256(opening))`. The light client verifies the pinned Ed25519 Witness signature. The vault checks RFC 6962 inclusion, confidentiality, asset, chain, recipient, amount, reference and exact-output mode. A consumed correlation ID cannot settle another invoice.
- **Delivery cross-check** independently checks the actual BSC USDT Transfer event before recording a demo payout. Opening an archived payment also triggers a separate BSC event check in the browser. The vault verifies signed log evidence. It does not independently replay the destination transaction or validate the full NEAR consensus chain.
- **Batch payroll** can shuffle recipients. This run keeps Alice before Bob and waits a fresh random interval of 45–180 seconds per transfer. The browser offers a policy preview. The operator script runs the live schedule and records separate receipts.
- **1Click self-service** fetches read-only USDT/USDC quotes. A wallet can sign a short-lived ERC-191 message with the current `intents.near` salt to read its own confidential balance. No grant token is sent to the browser.

## Budget and operating limits

| Operation | Exact output | Maximum balance debit |
| --- | ---: | ---: |
| Merchant | 2.00 USDT | 2.08 USDT |
| Alice | 2.13 USDT | 2.21 USDT |
| Bob | 2.60 USDT | 2.68 USDT |
| Total | 6.73 USDT | 6.97 USDT |

**Mainnet result.** One **8.00 USDT** deposit funded **6.73 USDT** in confirmed payouts. After the third payout, the operator reported **1.239934 USDT** remaining in the NEAR confidential balance. The three debits totaled 6.7600656 USDT, including 0.0300656 USDT above the delivered amounts. The reported balance is rounded to six decimal places.

The non-round buffer reduces the risk of matching the deposit to the sum of payouts by amount alone (§7.1). Observers can still compare public amounts and timing.

**Preflight limits.** The expected credit must be at least 7.95 USDT and the quoted minimum must be at least 7.90 USDT. Each payout allows up to 0.08 USDT in fees. At the minimum quote, all three maximum debits would leave 0.93 USDT. The operator checks the remaining caps plus a separate 0.50 USDT reserve before each payout. The reserve remains exposed to the service.

The funding and merchant wallets paid a combined 0.00009752265 BNB for the deposit, invoice creation and settlement. Including the two deployments and owner activation brings the six BSC transaction fees to 0.0003703817 BNB. The separate 0.05 USDT activation swap funded the NEAR owner. The operator paid the NEAR policy storage deposit from those proceeds.

The merchant used a MetaMask smart account. BscScan shows `redeemDelegations` on the outer transactions. Inspect the vault's `InvoiceCreated` and `InvoiceSettled` events in their logs. The [local verifier](scripts/wallet-delegation.ts) checks the merchant, delegation, recipient contract and exact inner calldata. The merchant's [EIP-7702 delegation](https://eips.ethereum.org/EIPS/eip-7702) remains in place after settlement.

The installed revision 1 policy permits only confidential USDT withdrawals to the three approved recipients. Each debit must fit 2.72 USDT, the daily total must fit 7 USDT and the grant permits three actions per hour. The separate USD budgets are 9 daily, 27 weekly and 71 monthly. Maximum debits leave only 0.03 USDT of daily token capacity. Retries or withdrawals of the retained balance may have to wait for a reset. The operator does not request a policy update.

The funding wallet makes one deposit. The merchant creates and settles the invoice using an independent BSC gas balance. Before funding, the operator checks for at least 0.00027 BNB in the merchant account, a live grant with over 48 hours remaining, a valid deposit order and three dry quotes within their caps. Only an insufficient confidential balance warning is expected before funding. A quote cannot guarantee later execution. The browser planner models custom amounts separately and has no access to the live grant.

## Threat model · §7.1

See [1ClickSwap API terms, section 7.1](https://docs.near-intents.org/security-compliance/terms-of-service), [OutLayer terms](https://app.outlayer.ai/terms) and the [Agent API owner requirements](https://github.com/NEAR-Intents-Agent-API/sdk-typescript#create-an-agent).

| Observer or failure | What SealPay does | Residual exposure |
| --- | --- | --- |
| Public chain observer | One pooled deposit, a retained balance and uneven payment times reduce direct matching signals. | Timing, exact amounts, top-ups, gas payers and reused addresses can link parties. The planner shows the scheduled time spread. It cannot estimate an anonymity probability. |
| Recipient | A receipt covers one payment without enumerating the treasury balance or the rest of the batch. | A recipient can disclose the receipt. On-chain settlement publishes its contents, reference and proof. |
| Infrastructure operator | Attestation and the signed Witness log let a verifier check specific integrity claims. | The private shard is permissioned. Validators, operators and compliance providers may have access. Screening and lawful disclosures still apply. |
| Compromised credential or failed provider | An allowlist, spending caps, persisted request IDs and an expiry limit exposure. | Operators must secure the owner key. The experimental mainnet service can lose funds or access to them. Contracts have no independent security audit. |

The wallet that funded the demo also deployed both contracts. All three destination USDT transfers show the same [token sender](https://bscscan.com/address/0x073C8a225c8Cf9d3f9157F5C1a1DbE02407f5720), which differs from the deposit wallet. A supplier examining a payout sees this sender in the transfer event. The shared sender, public amounts and timing still give observers clues. This demo deliberately publishes linked transactions for judging. Never publish a real employee roster, treasury funding history or a private receipt archive in this format.

## Reproduce locally

Tested with Node.js 24, pnpm 9.15.9 and Foundry 1.11.0. The wallet-free checks require public network access. No funded wallet or API keys are needed to inspect the deployed contracts.

```bash
pnpm install --frozen-lockfile
pnpm test:core
pnpm test:demo
(cd contracts && forge test -vv)
pnpm verify:tee
pnpm build
pnpm test:mainnet
pnpm test:wallet
pnpm --filter @sealpay/web preview --host 127.0.0.1 --port 4179 --strictPort
```

Visit [the local console](http://localhost:4179/verify). For browser tests, point `CHROME_PATH` at an installed Chromium-based browser if the standard executable is unavailable. The smoke suite uses real public proof and quote services. It mocks wallet authentication and briefly hides a settlement response to test failure handling, then restores the live connection before the contract challenges. The separate `pnpm test:mainnet` gate requires a funded, settled invoice, both payroll receipts and four observed contract rejections. It fails when evidence is missing.

### Operator workflow

Inspect the plan safely with the following commands. Without `--live` the scripts return before reading credentials or signing.

```bash
pnpm demo:agent
pnpm demo:invoice --wallet
pnpm demo:payroll
```

Before a new deposit the local operator can run `pnpm demo:preflight` for read-only checks. It requires a pending order. The completed run has no pending deposit. Linux operator commands use `flock` to prevent concurrent execution. For a separately approved live demonstration, see [the operator guide](docs/OPERATIONS.md). Use a dedicated account, read the applicable terms and keep amounts small. The demo uses MetaMask for BSC and a local protected NEAR credential for the owner. The agent's confidential balance is separate from a connected wallet's 1Click view.

## Source map

| Area | Entry point |
| --- | --- |
| Contracts and tests | [Solidity](contracts/src) · [Foundry tests](contracts/test/SealPay.t.sol) |
| Attestation and proofs | [TEE checks](packages/core/src/tee.ts) · [Receipt and tile verification](packages/core/src/receipt.ts) |
| Execution and recovery | [Agent](scripts/02-setup-agent-policy.ts) · [Invoice](scripts/03-run-invoice-flow.ts) · [Payroll](scripts/04-run-batch-payroll.ts) |
| Browser | [Audit](apps/web/src/Audit.tsx) · [Wallet tools](apps/web/src/Tools.tsx) · [Network calls](apps/web/src/chain.ts) |

## Contract license

SealPay’s Solidity files marked `SPDX-License-Identifier: MIT` use the [MIT License](LICENSE). Third-party dependencies retain their own licenses.

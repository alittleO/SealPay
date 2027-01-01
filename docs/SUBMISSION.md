Track: NEAR Intents — Confidential Intents | Nomination: Confidential Payments

# 参赛提交文案（HackQuest and X）

## 表单（HackQuest）

**Project name**

SealPay

自定义赛道（Custom Track）建议只选 `NEAR Intents`。将本文首行的赛道与提名声明放在项目简介（Project Description）开头。

**One-liner**

SealPay verifies supplier payments with a NEAR confidential receipt that omits the payer’s address.

**On-chain verification**

SealPay’s **pure-Solidity Ed25519 + RFC 6962 transparency-log light client on BNB Chain** verifies NEAR Witness signatures and receipt inclusion with **no custody pool, no trusted relayer, and no custom ZK circuits**.

**Problem**

A supplier needs to know which invoice a transfer paid. A treasury team wants to keep its other transactions private. Sharing a wallet address or a screenshot gives the supplier either too much information or too little proof.

**Solution**

NEAR Intents provides the confidential balance and issues a receipt for each withdrawal. SealPay binds the receipt’s payment reference to a BNB Smart Chain invoice and enforces one-time settlement. The browser independently totals the USDT transfer events for the recipient. The operator used a grant limited to three destinations, 2.72 USDT per debit, 7 USDT per day and three operations per hour. Two payroll payments used the same funded balance with randomized delays.

**What judges can verify today**

**[Would you release this order?](https://sealpay-bnb.vercel.app/verify#order-check)** Check two genuine payment receipts without the payer’s address and see why only one can settle invoice #1.

Open [https://sealpay-bnb.vercel.app/verify](https://sealpay-bnb.vercel.app/verify) and click **Verify invoice #1** without a wallet. Compare the expected and received amounts, match the recipient and reference, and open the receipt. [Invoice #1 settled at BSC block 142409365](https://bscscan.com/tx/0xaf546e3a8630e8ad24cc30fe53057e844a2b3335c744a209d66a37f161e631cb).

One **8.00 USDT** deposit funded **6.73 USDT** in BSC payouts, including 2.00 for the merchant, 2.13 for Alice and 2.60 for Bob. The operator reported **1.239934 USDT** remaining in the NEAR confidential balance after the last payout. This uneven buffer addresses the amount-matching risk described in §7.1. Public timing and amounts can still link payments.

Inspect three signed checkpoints, three distinct receipt proofs and three token transfers. The vault rejects replay with `InvoiceAlreadySettled`. The three modified receipts each fail inclusion with `InvalidMerkleProof`. Reproduce all four calls without signing a transaction.

**Evidence links**

[Deposit](https://bscscan.com/tx/0x849075d7f32c7e5bcae906b045631014b4c9193fa5f53add47a1fc57734e7745) · [Invoice creation](https://bscscan.com/tx/0x0a832a81ae7525e80d27df2e9ad6918f0cbfc9ef1e6b5984a3af08ab6c84cae4) · [Merchant](https://bscscan.com/tx/0xab15c96b99696d6a14261731099a0b5854c51300660abbdd3f207f7e02a18125) · [Alice](https://bscscan.com/tx/0x3e42839844026c4f363a40ab352340b9e690cb0fd58cd377b4168c055267305c) · [Bob](https://bscscan.com/tx/0x8c8a50b3ad7f506433c1c407f04a83c6b106a264c3958bd7a5c8267214b120a4)

**Technical implementation**

Solidity 0.8.26, Foundry, TypeScript, React 19, viem, NEAR Intents Agent API, NEAR Private Shard, 1Click, Intel TDX DCAP, Ed25519 and RFC 6962. The public site supports read-only verification and payroll planning. Invoice creation and settlement require a wallet. Only the local operator can run the funded agent. The public build contains no wallet keys or grant credentials.

**Privacy and limits**

The receipt omits the payer’s treasury account. BSC still reveals transaction timing, payees and amounts. The three demo recipients belong to the operator. Their transfers share a token sender. Publishing these records together links the payments. The service relies on permissioned infrastructure and an experimental mainnet API. Funds can be lost. The contracts have not undergone an independent security audit.

**Public contracts**

- [NearLogLightClient on BscScan](https://bscscan.com/address/0xa2DcAA7803732DEF5F1D0e1a0A020996F68580B3) · [Sourcify](https://repo.sourcify.dev/56/0xa2DcAA7803732DEF5F1D0e1a0A020996F68580B3)
- [ConfidentialInvoiceVault on BscScan](https://bscscan.com/address/0x8FFEe73Ec16B6CCf28e452c9F91A46e06997B7Da) · [Sourcify](https://repo.sourcify.dev/56/0x8FFEe73Ec16B6CCf28e452c9F91A46e06997B7Da)

## 公开链接清单（Submission Links）

在[赛事页面（HackQuest）](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon)提交前，逐项用未登录窗口验收并填入实际地址。四项均待公开链接确认。

- [x] 代码库（Codebase URL）：https://github.com/alittleO/SealPay
- [x] 演示站点（App website URL）：https://sealpay-bnb.vercel.app/verify
- [x] 产品介绍帖（URL of your X post introducing the product）：https://x.com/xiaoquantt/status/2138546221325426689
- [x] 视频演示（Video pitch URL）：https://youtu.be/iNrR0DLVj34

## 社交平台文案（X）

### 实盘演示（Mainnet Demo）

> Did this invoice get paid? Verify 2.00 USDT on BNB Chain with SealPay. The NEAR Intents receipt omits the payer address, and our pure-Solidity Ed25519 + RFC 6962 light client settles invoice #1 on BSC mainnet. Try replaying or tampering with the receipt—no wallet or gas needed: https://sealpay-bnb.vercel.app/verify #BNBChain #NEAR

import { isAddress, isHash, keccak256, toHex, type Hex } from "viem";
import { BSC_ASSETS } from "./constants.js";
import type { VerifiedReceiptBundle } from "./receipt.js";

type Invoice = {
  expectedChain: string;
  expectedAsset: string;
  expectedAmount: string;
  expectedRecipient: string;
  expectedReference: string;
  exactOutput: boolean;
  requireConfidential: boolean;
  settled: boolean;
  settledNullifier: Hex;
  settlementHash: string;
};

// 只核对本产品支持的 BSC USDT 精确到账条款。证明包含性、实际到账和合约核销分别验证。
export function matchInvoiceTerms(
  invoice: Invoice,
  terms: VerifiedReceiptBundle["terms"],
  correlationId: string,
) {
  if (
    terms.type !== "withdraw" ||
    terms.chain !== "bsc" ||
    terms.chain !== invoice.expectedChain ||
    terms.asset !== BSC_ASSETS.USDT.assetId ||
    terms.asset !== invoice.expectedAsset ||
    !invoice.requireConfidential ||
    terms.confidential !== true
  )
    throw new Error("Expected a confidential BSC USDT withdrawal.");
  if (
    !invoice.exactOutput ||
    "amount" in terms ||
    "min_amount_out" in terms ||
    "memo" in terms ||
    typeof terms.max_amount_in !== "string" ||
    !/^[1-9]\d*$/.test(terms.max_amount_in) ||
    typeof terms.amount_out !== "string" ||
    !/^[1-9]\d*$/.test(terms.amount_out) ||
    terms.amount_out !== invoice.expectedAmount
  )
    throw new Error("Exact amount does not match this invoice.");
  if (
    typeof terms.recipient !== "string" ||
    !isAddress(terms.recipient) ||
    terms.recipient !== invoice.expectedRecipient
  )
    throw new Error("Recipient does not match this invoice.");
  if (!terms.reference || terms.reference !== invoice.expectedReference)
    throw new Error("Payment reference does not match this invoice.");
  // 工作台兼容金库允许的结算字段。目标链哈希优先，缺省时沿用回执原文中的首个结算标识。
  const fallback = Object.keys(terms).find(
    (key) =>
      [
        "settlement_tx_hash",
        "tx_hash",
        "intent_hash",
        "transfer_intent_hash",
        "receipt_hash",
      ].includes(key) && terms[key],
  );
  const settlementHash =
    terms.destination_tx_hash ?? (fallback && terms[fallback]);
  if (
    typeof settlementHash !== "string" ||
    !settlementHash ||
    ("destination_tx_hash" in terms && !isHash(settlementHash))
  )
    throw new Error("Missing or invalid settlement identifier.");
  const nullifier = keccak256(toHex(correlationId));
  if (
    invoice.settled &&
    (invoice.settledNullifier !== nullifier ||
      invoice.settlementHash !== settlementHash)
  )
    throw new Error("Another payment settled this invoice.");
  return { nullifier, alreadySettled: invoice.settled };
}

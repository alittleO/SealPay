import assert from "node:assert/strict";
import test from "node:test";
import { keccak256, toHex } from "viem";
import { matchInvoiceTerms, BSC_ASSETS } from "./index.js";

const terms = {
  type: "withdraw",
  chain: "bsc",
  confidential: true,
  asset: BSC_ASSETS.USDT.assetId,
  amount_out: "2000000000000000000",
  max_amount_in: "2080000000000000000",
  reference: "invoice-test",
  recipient: "0x" + "1".repeat(40),
  destination_tx_hash: "0x" + "2".repeat(64),
};
const invoice = {
  expectedChain: terms.chain,
  expectedAsset: terms.asset,
  expectedAmount: terms.amount_out,
  expectedRecipient: terms.recipient,
  expectedReference: terms.reference,
  requireConfidential: true,
  exactOutput: true,
  settled: true,
  settledNullifier: keccak256(toHex("op")),
  settlementHash: terms.destination_tx_hash,
};

test("条款相符时区分未核销和同一回执已核销", () => {
  for (const settled of [false, true])
    assert.equal(
      matchInvoiceTerms({ ...invoice, settled }, terms, "op").alreadySettled,
      settled,
    );
});

test("核销标记和到账交易均须属于当前回执", () => {
  assert.throws(
    () => matchInvoiceTerms(invoice, terms, "other"),
    /Another payment/,
  );
  assert.throws(
    () =>
      matchInvoiceTerms({ ...invoice, settlementHash: "other" }, terms, "op"),
    /Another payment/,
  );
});

test("逐项拒绝错误发票及不符合精确到账模式的回执", () => {
  for (const delta of [
    { expectedReference: "other" },
    { expectedRecipient: "other" },
    { expectedAmount: "2" },
    { expectedChain: "eth" },
    { expectedAsset: "other" },
    { exactOutput: false },
    { requireConfidential: false },
  ])
    assert.throws(() =>
      matchInvoiceTerms({ ...invoice, ...delta }, terms, "op"),
    );
  const invalid: Record<string, string | boolean>[] = [
    { type: "transfer" },
    { confidential: false },
    { max_amount_in: "" },
    { memo: "" },
    { amount: "1" },
    { min_amount_out: "0" },
    { destination_tx_hash: "0x" },
  ];
  for (const delta of invalid)
    assert.throws(() =>
      matchInvoiceTerms(invoice, { ...terms, ...delta }, "op"),
    );
});

test("金库优先使用目标链哈希，缺省时使用原文中的首个结算标识", () => {
  const { destination_tx_hash, ...rest } = terms;
  const alternate = {
    ...rest,
    settlement_tx_hash: destination_tx_hash,
    tx_hash: "other",
  };
  assert.equal(
    matchInvoiceTerms(invoice, alternate, "op").alreadySettled,
    true,
  );
  assert.equal(
    matchInvoiceTerms(invoice, { intent_hash: "other", ...terms }, "op")
      .alreadySettled,
    true,
  );
  assert.throws(
    () =>
      matchInvoiceTerms(invoice, { intent_hash: "other", ...alternate }, "op"),
    /Another payment/,
  );
  assert.throws(
    () => matchInvoiceTerms(invoice, rest, "op"),
    /settlement identifier/,
  );
});

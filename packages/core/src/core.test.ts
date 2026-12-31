// SealPay Core 单元测试：验证 Witness 黄金向量、RFC 6962 瓦片路径编码、三层叶子哈希、§7.1 发薪调度与 Base58
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAntiCorrelationPayrollPlan,
  base58Encode,
  computeInclusionNodeCoords,
  encodeTileIndexPath,
  parseAndHashAuditOpening,
  tileWidthForSize,
  usdtToAtomic18,
  verifyWitnessEnvelope,
} from "./index.js";

test("verifyWitnessEnvelope validates real mainnet NEAR Witness snapshot", () => {
  const payload =
    '{"nonce":"de83984700f6399689e862a744eddb30d6c66182712b753db3b1497acf9c7811","checkpoint":"api.agentsonintents.com/log\\n23974\\nj0/jzz/cYpJzRjDU3xz1JhYz/nosmbZOgHNw+h2PYM0=\\n"}';
  const sig =
    "qaXA4iDf8mzDlrElq9mZCMyqVZWUZor1pnE2oH2/Kl72GeG5pFcn0YSwriawt5JctMn4w/mFMwpHeAlEzOWCAw==";

  const ckpt = verifyWitnessEnvelope(
    payload,
    sig,
    "de83984700f6399689e862a744eddb30d6c66182712b753db3b1497acf9c7811"
  );
  assert.equal(ckpt.signatureVerified, true);
  assert.equal(ckpt.treeSize, 23974n);
  assert.equal(
    ckpt.rootHashHex,
    "0x8f4fe3cf3fdc6292734630d4df1cf5261633fe7a2c99b64e807370fa1d8f60cd"
  );
  assert.equal(
    ckpt.sigR,
    "0xa9a5c0e220dff26cc396b125abd99908ccaa559594668af5a67136a07dbf2a5e"
  );
  assert.equal(
    ckpt.sigS,
    "0xf619e1b9a45727d184b0ae26b0b7925cb4c9f8c3f985330a47780944cce58203"
  );
});

test("tlog-tiles path encoding & width calculation match C2SP spec", () => {
  assert.equal(encodeTileIndexPath(0n), "000");
  assert.equal(encodeTileIndexPath(93n), "093");
  assert.equal(encodeTileIndexPath(1234n), "x001/234");
  assert.equal(encodeTileIndexPath(1234567n), "x001/x234/567");

  assert.equal(tileWidthForSize(0, 93n, 23974n), 166); // 23974 = 93 * 256 + 166
  assert.equal(tileWidthForSize(0, 92n, 23974n), 256);
  assert.equal(tileWidthForSize(1, 0n, 23974n), 93);
});

test("computeInclusionNodeCoords matches RFC 6962 for 7-leaf tree", () => {
  const coords6 = computeInclusionNodeCoords(6n, 7n);
  assert.deepEqual(coords6, [
    { level: 1, nodeIndex: 2n },
    { level: 2, nodeIndex: 0n },
  ]);
  const coords2 = computeInclusionNodeCoords(2n, 7n);
  assert.equal(coords2.length, 3);
});

test("parseAndHashAuditOpening verifies three-layer commitment", () => {
  const terms =
    '{"amount_out":"2000000000000000000","asset":"nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near","chain":"bsc","confidential":true,"destination_tx_hash":"0xabc","max_amount_in":"2050000000000000000","recipient":"0x1111111111111111111111111111111111111111","reference":"sealpay-v1-1-deadbeef","type":"withdraw"}';
  const crypto = globalThis.crypto;
  assert.ok(crypto);
  // 校验篡改 terms 时 evidenceHash 必须抛错
  const badOpening =
    'near-intents-agent-api/audit/v1\n{"action":"execute.receipt","createdAt":"2026-12-30T08:00:00.000Z","evidenceHash":"0000000000000000000000000000000000000000000000000000000000000000","resourceId":"op_test","salt":"MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="}';
  assert.throws(() => parseAndHashAuditOpening(badOpening, terms), /evidenceHash/);
});

test("buildAntiCorrelationPayrollPlan computes §7.1 buffer and policy", () => {
  const plan = buildAntiCorrelationPayrollPlan([
    { label: "Contractor A", address: "0x1111111111111111111111111111111111111111", amountUsdt: 2.13 },
    { label: "Contractor B", address: "0x2222222222222222222222222222222222222222", amountUsdt: 1.87 },
  ]);
  assert.equal(plan.items.length, 2);
  assert.equal(usdtToAtomic18(2.13), "2130000000000000000");
  assert.ok(plan.assessment.recommendedDepositUsdt > plan.assessment.totalPayoutUsdt + 1);
  assert.equal(plan.assessment.dispatchSpreadSeconds, plan.items[1].delaySeconds - plan.items[0].delaySeconds);
  assert.ok(plan.assessment.dispatchSpreadSeconds >= 45 && plan.assessment.dispatchSpreadSeconds <= 180);
  assert.equal(plan.recommendedAgentPolicy.destinations.mode, "only");
  assert.equal(base58Encode(new Uint8Array([0, 1])), "12");
});

import test from "node:test";
import assert from "node:assert/strict";
import { parseUnits, type Address } from "viem";
import {
  BscGasError,
  bscGasPrice,
  buildAntiCorrelationPayrollPlan,
} from "@sealpay/core";
import {
  asset,
  funding,
  invoiceAmount,
  requiredBalance,
  invoiceMax,
  matchesDeposit,
  payouts,
  reserve,
} from "./budget.js";
import { policyFor } from "./runtime.js";

const usdt = (amount: string) => parseUnits(amount, 18);
const recipients = [1, 2, 3].map(
  (n) => ("0x" + String(n).repeat(40)) as Address,
);

test("八枚 USDT 覆盖三笔最高扣款，留池金额与发票扣款上限独立", () => {
  assert.equal(funding, usdt("8"));
  assert.equal(BigInt(invoiceAmount), usdt("2"));
  assert.equal(BigInt(invoiceMax), usdt("2.08"));
  const { items } = buildAntiCorrelationPayrollPlan(
    recipients.slice(1).map((address, i) => ({
      label: String(i),
      address,
      amountUsdt: payouts[i + 1],
    })),
  );
  let left = funding - BigInt(invoiceMax);
  for (const item of items) {
    assert.equal(
      BigInt(item.maxAmountInAtomic) - BigInt(item.amountAtomic),
      usdt("0.08"),
    );
    left -= BigInt(item.maxAmountInAtomic);
  }
  assert.equal(left, usdt("1.03"));
  assert.equal(reserve, usdt("0.50"));
  assert.deepEqual(
    [0, 1, 2, 3].map(requiredBalance),
    ["7.47", "5.39", "3.18", "0.50"].map(usdt),
  );
  const policy = policyFor(recipients);
  assert.equal(BigInt(policy.limits.per_transaction[asset]), usdt("2.72"));
  assert.equal(BigInt(policy.limits.daily[asset]), usdt("7"));
  assert.deepEqual(policy.budget, {
    daily_usd: "9",
    weekly_usd: "27",
    monthly_usd: "71",
  });
  assert.equal(policy.max_actions_per_hour, 3);
  assert.equal(requiredBalance(0) - reserve, usdt("6.97"));
  assert.equal(usdt("7.9") - requiredBalance(0) + reserve, usdt("0.93"));
  for (const values of [[2.65], [2.6, 2.5, 2], [1, 1, 1, 1]])
    assert.throws(
      () =>
        buildAntiCorrelationPayrollPlan(
          values.map((amountUsdt, i) => ({
            amountUsdt,
            label: String(i),
            address: ("0x" + String(i + 1).repeat(40)) as Address,
          })),
        ),
      /demo allows/,
    );
});

test("恢复时拒绝旧充值单、错误资产、已收款状态和缩水报价", () => {
  const amount = funding.toString();
  const order = {
    action: "cross_chain_deposit",
    min_amount: amount,
    min_amount_out: usdt("7.992").toString(),
    expected_amount_out: amount,
    confidential: true,
    request: { origin_asset: asset, amount, confidential: true },
  };
  assert.ok(matchesDeposit(order));
  for (const v of ["7.90", "7.92", "8"])
    assert.ok(matchesDeposit({ ...order, min_amount_out: usdt(v).toString() }));
  assert.ok(
    !matchesDeposit({
      ...order,
      min_amount_out: (usdt("7.90") - 1n).toString(),
    }),
  );
  assert.ok(
    matchesDeposit({
      ...order,
      expected_amount_out: usdt("7.95").toString(),
      min_amount_out: usdt("7.90").toString(),
    }),
  );
  assert.ok(!matchesDeposit({ ...order, min_amount_out: undefined }));
  assert.ok(!matchesDeposit({ ...order, request: undefined }));
  assert.ok(matchesDeposit({ ...order, min_amount_out: amount }));
  assert.ok(!matchesDeposit({ ...order, min_amount: usdt("9").toString() }));
  assert.ok(
    !matchesDeposit({
      ...order,
      request: { ...order.request, amount: usdt("9").toString() },
    }),
  );
  assert.ok(
    !matchesDeposit({
      ...order,
      request: { ...order.request, origin_asset: "other" },
    }),
  );
  assert.ok(!matchesDeposit({ ...order, confidential: false }));
  assert.ok(
    !matchesDeposit({ ...order, deposit_seen_at: "2026-12-30T00:00:00Z" }),
  );
  assert.ok(
    !matchesDeposit({
      ...order,
      expected_amount_out: (usdt("7.95") - 1n).toString(),
    }),
  );
  assert.ok(
    !matchesDeposit({
      ...order,
      quote: { min_amount_out: usdt("7.89").toString() },
    }),
  );
});

test("逐次读取 BSC 实时报价，拒绝零价、超价、错链和节点错误", async () => {
  const prices = [50_000_000n, 100_000_000n, 0n, 100_000_001n, 1_000_000_000n];
  const client = {
    getChainId: async () => 56,
    getGasPrice: async () => {
      if (!prices.length) throw new Error("离线");
      return prices.shift()!;
    },
  };
  await assert.rejects(
    bscGasPrice({ ...client, getChainId: async () => 137 }),
    BscGasError,
  );
  assert.equal(await bscGasPrice(client), 50_000_000n);
  assert.equal(await bscGasPrice(client), 100_000_000n);
  for (let i = 0; i < 3; i++)
    await assert.rejects(bscGasPrice(client), BscGasError);
  await assert.rejects(bscGasPrice(client), /离线/);
});

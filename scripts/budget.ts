// 金额按 BSC USDT 的 18 位精度计算，入池、发票和发薪共用一份预算。
import { BSC_ASSETS, bridgeFeeLimitUsdt, usdtToAtomic18 } from "@sealpay/core";
import type { ExecutionDetails } from "@sealpay/core/node";
import { formatUnits } from "viem";

export const asset = BSC_ASSETS.USDT.assetId;
export const payouts = [2, 2.13, 2.6] as const;
export const funding = BigInt(usdtToAtomic18(8));
const fee = BigInt(usdtToAtomic18(bridgeFeeLimitUsdt));
export const invoiceAmount = usdtToAtomic18(payouts[0]);
export const invoiceMax = (BigInt(invoiceAmount) + fee).toString();
// 预期、最差报价与实收余额分别检查，避免把三者混为一谈。
export const expectedFloor = BigInt(usdtToAtomic18(7.95));
export const minimumCredit = BigInt(usdtToAtomic18(7.9));
export const reserve = BigInt(usdtToAtomic18(0.5));
export const debitCaps = payouts.map((n) => BigInt(usdtToAtomic18(n)) + fee);
export function requiredBalance(index: number) {
  if (!Number.isInteger(index) || index < 0 || index > debitCaps.length)
    throw new RangeError("无效的付款序号");
  return debitCaps.slice(index).reduce((sum, n) => sum + n, reserve);
}
const display = (value: bigint) => formatUnits(value, BSC_ASSETS.USDT.decimals);
export const plan =
  `一次入池 ${display(funding)} USDT，发票 ${payouts[0].toFixed(2)}，发薪 ${payouts[1]} + ${payouts[2]}，` +
  `每笔桥费上限 ${display(fee)}，至少留池 ${display(reserve)} USDT。`;

// 固定金额充值单的 min_amount 应等于本次入金。恢复任务时也拒绝旧单和不匹配的报价。
export function matchesDeposit(d: ExecutionDetails) {
  const req = d.request;
  const valid = (v: unknown, floor: bigint) =>
    typeof v === "string" && /^\d+$/.test(v) && BigInt(v) >= floor;
  const expected = d.expected_amount_out ?? d.quote?.amount_out;
  const minimum =
    d.min_amount_out ?? d.quoted_min_amount_out ?? d.quote?.min_amount_out;
  return (
    (d.action === "cross_chain_deposit" || d.action === "deposit") &&
    d.min_amount === funding.toString() &&
    [d.amount, d.quote?.amount_in].every(
      (v) => v == null || v === funding.toString(),
    ) &&
    !d.memo &&
    !d.deposit_seen_at &&
    d.confidential === true &&
    req?.origin_asset === asset &&
    req.amount === funding.toString() &&
    (!req.destination_asset || req.destination_asset === asset) &&
    req.confidential === true &&
    valid(expected, expectedFloor) &&
    valid(minimum, minimumCredit) &&
    [d.expected_amount_out, d.quote?.amount_out].every(
      (v) => v == null || valid(v, expectedFloor),
    ) &&
    [d.min_amount_out, d.quoted_min_amount_out, d.quote?.min_amount_out].every(
      (v) => v == null || valid(v, minimumCredit),
    )
  );
}

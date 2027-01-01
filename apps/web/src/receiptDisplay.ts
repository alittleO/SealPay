import { formatUnits } from "viem";
import type { Payment } from "./bundle";

// 保留最少两位小数，绝不把更小的差额四舍五入成相等。
export function money(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return whole + "." + fraction.padEnd(2, "0");
}

export function receiptPreview(payment?: Payment) {
  try {
    if (!payment) return;
    const { amount_out, recipient, reference } = JSON.parse(
      payment.receipt.terms,
    );
    if (typeof reference === "string" && typeof recipient === "string")
      return {
        amount: money(formatUnits(BigInt(amount_out), 18)),
        recipient,
        reference,
      };
  } catch {
    // 损坏的归档仍允许进入验证，给出明确错误而非空白页。
  }
}

// 与发票共用第 03 步的一次入池，保留随机间隔和独立引用，避免重启改变请求。
import { setTimeout as sleep } from "node:timers/promises";
import { buildAntiCorrelationPayrollPlan, usdtToAtomic18 } from "@sealpay/core";
import { payouts, requiredBalance, debitCaps } from "./budget.js";
import { ensure, run, save } from "./runtime.js";
import { balance, pay, publish } from "./payments.js";

await run("payroll", async (s, api) => {
  ensure(
    !s.returns && s.payments.invoice && s.hashes.fund && s.hashes.settle,
    "请先完成入池和发票核销。",
  );
  s.items ??= buildAntiCorrelationPayrollPlan(
    [
      { label: "A", address: s.recipients[1], amountUsdt: payouts[1] },
      { label: "B", address: s.recipients[2], amountUsdt: payouts[2] },
    ],
    { preserveOrder: true },
  ).items;
  // 恢复时再次绑定两笔的目标、上限与顺序，防止错误的本地计划扩大付款。
  ensure(
    s.items.length === 2 &&
      s.items.every(
        (item, i) =>
          item.address.toLowerCase() === s.recipients[i + 1].toLowerCase() &&
          item.amountUsdt === payouts[i + 1] &&
          BigInt(item.maxAmountInAtomic) === debitCaps[i + 1] &&
          item.amountAtomic === usdtToAtomic18(payouts[i + 1]),
      ) &&
      s.items[0].reference !== s.items[1].reference,
    "排程与已批准的地址或金额不符。",
  );
  save(s);
  for (const [i, item] of s.items.entries()) {
    const name = i === 0 ? "first" : "second";
    // 恢复第二笔时，第一笔后的旧余额下限已经不再适用。
    if (s.payments[name]) {
      publish(s);
      continue;
    }
    if (!s.keys[name]) {
      ensure(
        (await balance(api, s)) >= requiredBalance(i + 1),
        "留池余额不足。",
      );
      // 串行执行，上笔确认后再计时，避免钱包并发受限或追赶原定时间造成聚集。
      const delay = item.delaySeconds - (s.items[i - 1]?.delaySeconds ?? 0);
      console.log("等待错峰出金，秒数", delay);
      await sleep(delay * 1000);
    }
    await pay(
      api,
      s,
      name,
      item.address,
      item.amountAtomic,
      item.maxAmountInAtomic,
      item.reference,
    );
    ensure(
      (await balance(api, s)) >= requiredBalance(i + 2),
      "付款后留池余额不足。",
    );
    publish(s);
  }
  console.log("两笔独立付款证明已写入演示证据文件。");
});

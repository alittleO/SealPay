// 应急取回只向已确认的商户地址出金。按序号恢复，必须逐笔明确批准，不推断全额。
import { parseUnits, formatUnits } from "viem";
import { bridgeFeeLimitUsdt, usdtToAtomic18, demoLimits } from "@sealpay/core";
import {
  ensure,
  run,
  save,
  asset,
  checkPolicy,
  type State,
} from "./runtime.js";
import { checkGrant, checkQuote } from "./preflight.js";
import { pay, balance } from "./payments.js";
import type { AgentApi } from "@sealpay/core/node";
import { lookupWithdrawal } from "./recovery.js";

const steps = (s: State) => [
  "invoice",
  "first",
  "second",
  ...Object.keys(s.returns ?? {}),
];

function archivedForReturn(s: State, name: string) {
  const closed = s.archived?.find((a) => a.name === name && a.returnStatus);
  if (!closed) return false;
  ensure(
    s.returns &&
      closed.id === s.operations[name] &&
      closed.key === s.keys[name],
    "取回归档与原操作不一致。",
  );
  return true;
}

// 归档只改变本地恢复点，不调用出金。所有待核实项均匹配后才一次落盘。
export async function reviewForReturn(
  api: AgentApi,
  s: State,
  seq: number,
  confirmation?: string,
  persist = save,
) {
  ensure(s.hashes.fund && !s.walletRequest, "缺少入金记录或仍有钱包请求。");
  const pending: NonNullable<State["archived"]> = [];
  for (const name of steps(s)) {
    // 恢复当前取回序号时始终沿用原键。要归档它，须明确进入归档流程。
    if (
      (name === "return-" + seq && s.returns?.[name]) ||
      s.payments[name] ||
      archivedForReturn(s, name)
    )
      continue;
    if (!s.keys[name] && !s.operations[name] && !s.returns?.[name]) continue;
    const { key, id, op } = await lookupWithdrawal(api, s, name);
    const status = op.status;
    ensure(
      status === "SUCCESS" || status === "REFUNDED" || status === "FAILED",
      "原出金尚未取得明确终态，禁止归档和取回。",
    );
    pending.push({ name, key, id, returnStatus: status });
  }
  if (!pending.length) {
    ensure(confirmation === undefined, "没有与确认内容匹配的待归档出金。");
    return;
  }
  const expected = pending.map((a) => a.name + ":" + a.returnStatus).join(",");
  ensure(
    confirmation === expected,
    "以下出金已结束但缺少本地回执。若决定永久停止原付款并仅取回余额，单独使用 --archive-terminal=" +
      expected,
  );
  // 保留原键与请求摘要，补回中断时未落盘的操作编号。不伪造付款回执。
  for (const a of pending) s.operations[a.name] = a.id;
  (s.archived ??= []).push(...pending);
  s.returns ??= {};
  persist(s);
}

export function returnPlan(
  s: State,
  seq: number,
  amount: string,
  confirmed: string,
) {
  ensure(
    s.hashes.fund &&
      !s.walletRequest &&
      s.recipients[0] &&
      confirmed.toLowerCase() === s.recipients[0].toLowerCase(),
    "缺少入金记录或指定地址不匹配。",
  );
  ensure(
    Number.isSafeInteger(seq) &&
      seq >= 1 &&
      /^(0|[1-9]\d?)(?:\.\d{1,6})?$/.test(amount) &&
      amount,
    "取回序号或金额无效。",
  );
  const name = "return-" + seq;
  const out = parseUnits(amount, 18);
  const max = out + BigInt(usdtToAtomic18(bridgeFeeLimitUsdt));
  ensure(
    out > 0n && max <= BigInt(usdtToAtomic18(demoLimits.perTransaction)),
    "取回金额超限。",
  );
  const entries = s.returns ?? {};
  const prior = entries[name];
  ensure(
    !s.payments[name] &&
      !archivedForReturn(s, name) &&
      (prior
        ? prior.amount === out.toString() && prior.max === max.toString()
        : !s.keys[name] &&
          !s.operations[name] &&
          seq === Object.keys(entries).length + 1) &&
      steps(s).every(
        (k) =>
          (k === name && !!prior) ||
          s.payments[k] ||
          archivedForReturn(s, k) ||
          (!s.keys[k] && !s.operations[k] && !entries[k]),
      ),
    "存在未核实的出金或该序号已使用。",
  );
  return {
    name,
    entry: prior ?? {
      amount: out.toString(),
      max: max.toString(),
      reference: "sp-" + crypto.randomUUID(),
    },
  };
}

if (process.argv[1]?.endsWith("return-balance.ts"))
  await run("return", async (s, api) => {
    const arg = (k: string) =>
      process.argv.find((a) => a.startsWith("--" + k + "="))?.split("=")[1] ??
      "";
    const archive = process.argv.find((a) =>
      a.startsWith("--archive-terminal="),
    );
    const confirm = process.argv.includes("--confirm-return");
    ensure(!archive || !confirm, "归档与取回必须分开执行。");
    const seq = Number(arg("seq"));
    await reviewForReturn(
      api,
      s,
      archive ? 0 : seq,
      archive?.slice("--archive-terminal=".length),
    );
    if (archive) {
      console.log("终态已归档，原付款已锁定。本次未发起出金。");
      return;
    }
    if (!confirm && !arg("seq") && !arg("amount") && !arg("merchant")) {
      console.log("没有需要归档的出金。本次仅查询，未发起取回。");
      return;
    }
    const { name, entry } = returnPlan(s, seq, arg("amount"), arg("merchant"));
    ensure(confirm, "需要独立确认取回。");
    console.log(
      "只向商户取回",
      formatUnits(BigInt(entry.amount), 18),
      "USDT，最高扣款",
      formatUnits(BigInt(entry.max), 18),
    );
    // 新取回序号必须先通过预检，再保存金额和付款引用。已归档的原付款始终保持锁定。
    if (!s.returns?.[name]) {
      await checkPolicy(api, s);
      await checkGrant(api, s);
      ensure(
        (await balance(api, s)) >= BigInt(entry.max),
        "实际可用余额不足，未发起本笔取回。",
      );
      await checkQuote(api, s, {
        asset,
        chain: "bsc",
        amount_out: entry.amount,
        max_amount_in: entry.max,
        recipient: s.recipients[0].toLowerCase(),
        confidential: true,
        reference: entry.reference,
      });
    }
    (s.returns ??= {})[name] = entry;
    save(s);
    await pay(
      api,
      s,
      name,
      s.recipients[0],
      entry.amount,
      entry.max,
      entry.reference,
    );
    console.log("取回已确认，回执保存在本地。");
  });

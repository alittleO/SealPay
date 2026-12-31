// 入金前独立预检。只读策略、授权、充值单和三条出金路线，禁止向报价接口传递执行键。
import { formatUnits } from "viem";
import { usdtToAtomic18 } from "@sealpay/core";
import { type AgentApi } from "@sealpay/core/node";
import { asset, debitCaps, matchesDeposit, payouts } from "./budget.js";
import {
  checkPolicy,
  checked,
  ensure,
  publicLabel,
  save,
  type State,
} from "./runtime.js";
import type { Withdrawal } from "./recovery.js";

export async function checkGrant(api: AgentApi, s: State, hours = 0) {
  ensure(
    s.agent && s.grant && s.credential && s.expires && s.ownerId,
    "代理授权缺失。",
    "GRANT_INVALID",
  );
  const agent = s.agent;
  const list = await checked(() => api.listGrants(agent), "GRANT_UNAVAILABLE");
  const grant = list.find((g) => g.grant_id === s.grant);
  ensure(
    grant &&
      grant.agent_id === s.agent &&
      !grant.revoked_at &&
      grant.owner_message.agent_id === s.agent &&
      grant.owner_message.credential === s.credential.commitment &&
      grant.owner_message.owner.type === "near" &&
      grant.owner_message.owner.account_id === s.ownerId &&
      Date.parse(grant.expires_at) === Date.parse(s.expires),
    "授权已撤销或凭证不一致。",
    "GRANT_INVALID",
  );
  ensure(
    Date.parse(grant.expires_at) > Date.now() + hours * 3600000,
    "授权已失效或剩余时间不足。",
    "GRANT_LIFETIME",
  );
}
export async function checkOrder(api: AgentApi, s: State) {
  const deposit = s.deposit;
  ensure(deposit && s.operations.deposit, "缺少原入池订单。", "ORDER_INVALID");
  const pending = await checked(
    () => api.getStatus(s.operations.deposit),
    "ORDER_UNAVAILABLE",
  );
  ensure(
    pending.type === "deposit" &&
      pending.status === "PENDING_DEPOSIT" &&
      pending.agent_id === s.agent &&
      pending.correlation_id === s.operations.deposit &&
      matchesDeposit(pending.details) &&
      pending.details.expires_at === deposit.expires &&
      pending.details.deposit_address?.toLowerCase() ===
        deposit.address.toLowerCase() &&
      Date.parse(deposit.expires) > Date.now() + 90000,
    "充值地址、金额、状态或有效期不符。",
    "ORDER_INVALID",
  );
}

export async function checkQuote(
  api: AgentApi,
  s: State,
  request: Withdrawal,
  beforeFunding = false,
) {
  const { agent, credential } = s;
  ensure(agent && credential, "缺少付款授权。", "GRANT_INVALID");
  const dry = await checked(
    () =>
      api.forGrant(credential.token).withdraw(agent, { ...request, dry: true }),
    "QUOTE_UNAVAILABLE",
  );
  const warnings = dry.warnings.map((w) => publicLabel(w.code));
  if (warnings.length) console.log("预报价提示", warnings);
  const cost = dry.quote?.amount_in;
  ensure(
    dry.dry === true && dry.type === "withdraw",
    "预报价响应不符。",
    "QUOTE_INVALID",
  );
  ensure(!dry.owner_approval, "出金需要所有者另行授权。", "APPROVAL_REQUIRED");
  ensure(
    !warnings.includes("above_max_amount_in"),
    "报价超过单笔上限。",
    "QUOTE_OVER_CAP",
  );
  ensure(
    !warnings.includes("high_fee"),
    "报价存在高费告警。",
    "QUOTE_HIGH_FEE",
  );
  ensure(
    !warnings.some(
      (w) => w === "route_unavailable" || w === "provider_would_refuse",
    ),
    "出金路线不可用。",
    "ROUTE_UNAVAILABLE",
  );
  ensure(
    warnings.every((code) => beforeFunding && code === "insufficient_balance"),
    "出金报价有未处理的告警。",
    "QUOTE_WARNING",
  );
  ensure(
    cost &&
      /^\d+$/.test(cost) &&
      BigInt(cost) > 0n &&
      dry.quote.amount_out === request.amount_out,
    "报价缺失或目标金额不符。",
    "QUOTE_INVALID",
  );
  ensure(
    BigInt(cost) <= BigInt(request.max_amount_in),
    "报价超过单笔上限。",
    "QUOTE_OVER_CAP",
  );
  return BigInt(cost);
}

export async function preflight(api: AgentApi, s: State) {
  ensure(
    !s.hashes.fund && !s.walletRequest && s.recipients.length === 3,
    "已有入金记录或钱包请求。",
    "REQUEST_CHANGED",
  );
  await checkPolicy(api, s);
  await checkGrant(api, s, 48);
  console.log("第一版策略与授权已核对，剩余超过 48 小时。");
  await checkOrder(api, s);
  console.log("原订单待入金，报价与期限检查通过。");
  for (const [i, value] of payouts.entries()) {
    const cost = await checkQuote(
      api,
      s,
      {
        asset,
        chain: "bsc",
        amount_out: usdtToAtomic18(value),
        max_amount_in: debitCaps[i].toString(),
        recipient: s.recipients[i].toLowerCase(),
        confidential: true,
        reference: "sp-" + crypto.randomUUID(),
      },
      true,
    );
    console.log(
      ["Merchant", "Alice", "Bob"][i],
      "到账",
      value,
      "预计扣款",
      formatUnits(cost, 18),
      "USDT",
    );
  }
  await checkOrder(api, s);
}

// 仅在本地没有广播痕迹，且服务端明确给出未付款过期终态时允许弃用旧订单。
export async function retireDeposit(api: AgentApi, s: State, persist = save) {
  const id = s.operations.deposit,
    key = s.keys.deposit;
  ensure(
    s.deposit &&
      id &&
      key &&
      !s.hashes.fund &&
      !s.walletHistory?.fund &&
      !s.walletRequest &&
      s.unlockNonce === undefined &&
      Date.parse(s.deposit.expires) < Date.now(),
    "原订单未到期或有广播记录。",
  );
  const op = await api.getStatus(id);
  ensure(op.type === "deposit", "操作类型不匹配。");
  const d = op.details;
  ensure(
    op.type === "deposit" &&
      op.status === "FAILED" &&
      op.failure_code === "deposit_expired" &&
      op.correlation_id === id &&
      op.agent_id === s.agent &&
      d.deposit_address?.toLowerCase() === s.deposit.address.toLowerCase() &&
      d.expires_at === s.deposit.expires &&
      !d.deposit_seen_at &&
      !d.tx_hash &&
      !d.destination_tx_hash &&
      !d.refund_tx_hash &&
      !d.intent_hash &&
      !d.amount_in &&
      !["deposit_tx_hash", "deposit_amount", "deposited_amount"].some(
        (k) => Reflect.get(d, k) != null,
      ),
    "原单尚未确认为未付款过期，禁止换单。",
  );
  (s.archived ??= []).push({ id, key, name: "deposit" });
  delete s.deposit;
  delete s.keys.deposit;
  delete s.operations.deposit;
  persist(s);
}

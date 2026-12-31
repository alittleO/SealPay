// 所有 API 与订单使用内存替身。入金、换单、余额取回均不发起网络请求。
import test from "node:test";
import assert from "node:assert/strict";
import type { AgentApi } from "@sealpay/core/node";
import type { Address } from "viem";
import { checkGrant, preflight, retireDeposit } from "./preflight.js";
import { walletErrorCode } from "./wallet-invoice.js";
import { returnPlan } from "./return-balance.js";
import { policyFor, type State } from "./runtime.js";
import { asset, funding, debitCaps } from "./budget.js";

const addr = (n: number) => ("0x" + String(n).repeat(40)) as Address;
const later = (hours: number) =>
  new Date(Date.now() + hours * 3600000).toISOString();
function fixture() {
  const s: State = {
    ownerId: "demo",
    agent: "a",
    grant: "g",
    credential: { token: "fake", commitment: "c" },
    expires: later(52),
    recipients: [addr(1), addr(2), addr(3)],
    deposit: { address: addr(4), expires: later(10) },
    operations: { deposit: "op" },
    keys: { deposit: "k" },
    hashes: {},
    payments: {},
  };
  const amount = funding.toString();
  const order = {
    type: "deposit",
    agent_id: "a",
    status: "PENDING_DEPOSIT",
    correlation_id: "op",
    failure_code: "",
    details: {
      deposit_address: addr(4),
      expires_at: s.deposit!.expires,
      action: "cross_chain_deposit",
      request: { origin_asset: asset, amount, confidential: true },
      min_amount: amount,
      expected_amount_out: amount,
      min_amount_out: "7920000000000000000",
      confidential: true,
      deposit_seen_at: undefined as string | undefined,
    },
  };
  const grant = {
    grant_id: "g",
    agent_id: "a",
    expires_at: s.expires,
    revoked_at: null as string | null,
    owner_message: {
      agent_id: "a",
      owner: { type: "near", account_id: "demo" },
      credential: "c",
    },
  };
  const routes = [
    "insufficient_balance",
    "insufficient_balance",
    "insufficient_balance",
  ];
  let count = 0;
  const api = {
    getStatus: async () => order,
    getPolicy: async () => ({
      status: "APPLIED",
      revision: 1,
      provider_policy_synced: true,
      policy: policyFor(s.recipients),
    }),
    listGrants: async () => [grant],
    forGrant: () => ({
      withdraw: async (
        _: string,
        r: {
          dry: boolean;
          recipient: string;
          amount_out: string;
          max_amount_in: string;
        },
      ) => {
        const i = count++;
        assert.equal(r.dry, true);
        assert.equal(r.recipient, s.recipients[i]);
        assert.equal(r.max_amount_in, debitCaps[i].toString());
        if (routes[i] === "unavailable") throw new Error("route_unavailable");
        return {
          dry: true,
          type: "withdraw",
          owner_approval: false,
          warnings: [{ code: routes[i] }],
          quote: { amount_in: r.max_amount_in, amount_out: r.amount_out },
        };
      },
    }),
  } as unknown as AgentApi;
  return { s, api, grant, order, routes, count: () => count };
}
test("三笔预检均只允许余额不足，任一路高费或无路线立即拦截入金", async () => {
  const ok = fixture();
  await preflight(ok.api, ok.s);
  assert.equal(ok.count(), 3);
  for (const issue of ["high_fee", "unavailable", "above_max_amount_in"])
    for (let i = 0; i < 3; i++) {
      const x = fixture();
      x.routes[i] = issue;
      let funded = false;
      const reason =
        issue === "high_fee"
          ? "QUOTE_HIGH_FEE"
          : issue === "unavailable"
            ? "QUOTE_UNAVAILABLE"
            : "QUOTE_OVER_CAP";
      await assert.rejects(
        preflight(x.api, x.s).then(() => (funded = true)),
        (err) => walletErrorCode(err) === reason,
      );
      assert(!funded);
      assert.equal(x.count(), i + 1);
    }
});
test("授权不足 48 小时、已撤销或凭证不符，不能入池", async () => {
  const { api, s, grant } = fixture();
  grant.expires_at = s.expires = later(47);
  await assert.rejects(
    checkGrant(api, s, 48),
    (err) => walletErrorCode(err) === "GRANT_LIFETIME",
  );
  await checkGrant(api, s);
  grant.revoked_at = later(-1);
  await assert.rejects(
    checkGrant(api, s),
    (err) => walletErrorCode(err) === "GRANT_INVALID",
  );
  grant.revoked_at = null;
  grant.owner_message.credential = "other";
  await assert.rejects(
    checkGrant(api, s),
    (err) => walletErrorCode(err) === "GRANT_INVALID",
  );
});
test("只有原充值单已失效且未付款才允许换单", async () => {
  const { api, s, order } = fixture();
  const run = () => retireDeposit(api, s, () => {});
  await assert.rejects(run());
  s.deposit!.expires = order.details.expires_at = later(-25);
  await assert.rejects(run());
  order.status = "FAILED";
  order.failure_code = "deposit_expired";
  order.details.deposit_seen_at = later(-2);
  await assert.rejects(run());
  order.details.deposit_seen_at = undefined;
  s.hashes.fund = "0x11";
  await assert.rejects(run());
  delete s.hashes.fund;
  await run();
  assert(
    !s.deposit &&
      !s.keys.deposit &&
      !s.operations.deposit &&
      s.archived?.length === 1,
  );
});
test("取回只允许商户，禁止跳号、在途付款、变更已锁定金额和超限", () => {
  const { s } = fixture();
  s.hashes.fund = "0x12";
  assert.throws(() => returnPlan(s, 1, "1", addr(2)));
  assert.throws(() => returnPlan(s, 2, "1", addr(1)));
  assert.throws(() => returnPlan(s, 1, "2.65", addr(1)));
  s.operations.first = "waiting";
  assert.throws(() => returnPlan(s, 1, "1", addr(1)));
  delete s.operations.first;
  const plan = returnPlan(s, 1, "1", addr(1));
  s.returns = { [plan.name]: plan.entry };
  assert.throws(() => returnPlan(s, 1, "1.1", addr(1)));
  assert.deepEqual(returnPlan(s, 1, "1", addr(1)), plan);
});

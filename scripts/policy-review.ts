// 已有授权只读校验，限额和三个白名单地址必须与初次签署时一致。
import { matchesPolicy, type Policy, type AgentApi } from "@sealpay/core/node";
import { ensure, policyFor, type State } from "./runtime.js";

export async function reviewPolicy(api: AgentApi, s: State, original: Policy) {
  ensure(
    s.agent &&
      s.grant &&
      s.ownerId &&
      !s.signed &&
      s.expires &&
      Date.parse(s.expires) > Date.now(),
    "原授权缺失或已过期。",
  );
  const current = await api.getPolicy(s.agent);
  const expected = policyFor(s.recipients);
  ensure(
    current.status === "APPLIED" &&
      current.revision === 1 &&
      current.provider_policy_synced &&
      matchesPolicy(current.policy, original) &&
      matchesPolicy(original, expected),
    "第一版策略未同步或与已确认的白名单、限额不符。",
  );
}

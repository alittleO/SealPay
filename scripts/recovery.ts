// 每个写入只绑定到一个确定的请求体和授权。网络故障不能改变幂等键。
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AgentApiError,
  AgentApiRequestError,
  type AgentApi,
} from "@sealpay/core/node";
import {
  ensure,
  diagnostic,
  requestKey,
  save,
  Stop,
  type State,
} from "./runtime.js";
import type { Hex } from "viem";

export type Withdrawal = {
  asset: string;
  chain: string;
  amount_out: string;
  max_amount_in: string;
  confidential: true;
  recipient: string;
  reference: string;
};
// 请求摘要独立于幂等键。人工释放后也不能修改目标、金额、授权或付款引用。
function fingerprint(id: string, grant: string, request: Withdrawal) {
  return createHash("sha256")
    .update(JSON.stringify([id, grant, request]))
    .digest("hex");
}
// 错误码与实际资金迹象矛盾时，以最保守结果为准，禁止自动或手动换键。
function hasExecutionEvidence(details: object) {
  return [
    "tx_hash",
    "destination_tx_hash",
    "settlement_tx_hash",
    "intent_hash",
    "refund_tx_hash",
    "delivered",
    "partial_failure",
    "partial_success",
  ].some((k) => Boolean(Reflect.get(details, k)));
}

// 进入取回模式后只允许未归档的取回序号继续，不得复用原演示付款或已关闭的序号。
export function checkWithdrawalOpen(s: State, name: string) {
  ensure(
    (!s.returns || s.returns[name]) &&
      !s.archived?.some((a) => a.name === name && a.returnStatus),
    "已进入取回模式或该笔已归档，禁止重新出金。",
  );
}

export async function submitWithdrawal(
  api: AgentApi,
  s: State,
  name: string,
  request: Withdrawal,
  persist = save,
  pause: (ms: number) => Promise<unknown> = sleep,
) {
  checkWithdrawalOpen(s, name);
  const id = s.agent;
  ensure(id && s.grant && s.credential, "缺少付款凭证。");
  const digest = fingerprint(id, s.grant, request);
  const digests = (s.requestDigests ??= {});
  ensure(
    (!s.keys[name] && !digests[name]) || digests[name] === digest,
    "原出金请求或授权不匹配。",
  );
  digests[name] = digest;
  const agent = api.forGrant(s.credential.token);
  const retries = (s.retries ??= {});
  let reconcile = !!s.keys[name];
  async function lookup(key: string) {
    const result = await api.lookupOperations(id!, key);
    ensure(
      !result.retired.length && result.data.length <= 1,
      "原键关联多笔或已归档，停止重发。",
    );
    const found = result.data[0];
    if (!found) return undefined;
    ensure(
      found.type === "withdraw" &&
        found.agent_id === id &&
        found.correlation_id &&
        (!found.details.request ||
          Object.entries(request).every(([k, v]) => {
            const actual = Reflect.get(found.details.request!, k);
            return actual === undefined || actual === v;
          })),
      "原键与查回的操作不一致。",
    );
    return found;
  }
  // 已记录的拒绝也会出现在查询结果中，仅下列两个原因明确表示未发送。
  const refused = (status: string, code: string | null, details: object) =>
    status === "FAILED" &&
    !hasExecutionEvidence(details) &&
    (code === "wallet_busy" || code === "provider_rate_limited");
  async function backoff(
    rotate: boolean,
    code?: string | null,
    apiErr?: AgentApiError,
  ) {
    const attempt = retries[name] ?? 0;
    ensure(attempt < 5, "重试次数已用尽，请核查原操作。");
    const until = Date.parse(apiErr?.availableAt ?? "");
    const delay = Math.max(
      1000 * 2 ** attempt,
      (apiErr?.retryAfterSeconds ??
        (code === "provider_rate_limited" ? 10 : 0)) * 1000,
      Number.isFinite(until) ? until - Date.now() : 0,
    );
    ensure(delay <= 2147483647, "退避时间超限，停止重试。");
    await pause(delay);
    retries[name] = attempt + 1;
    if (rotate) delete s.keys[name];
    persist(s);
    reconcile = !rotate;
  }
  for (;;) {
    const { idempotencyKey: key } = requestKey(s, name, persist);
    if (reconcile) {
      const recovered = await lookup(key);
      if (recovered) {
        if (
          !refused(recovered.status, recovered.failure_code, recovered.details)
        )
          return recovered.correlation_id;
        await backoff(true, recovered.failure_code);
        continue;
      }
    }
    try {
      const op: Awaited<ReturnType<AgentApi["withdraw"]>> =
        await agent.withdraw(id, request, { idempotencyKey: key });
      ensure(
        op.type === "withdraw" && op.agent_id === id && op.correlation_id,
        "出金响应与请求不符。",
      );
      if (refused(op.status, op.failure_code, op.details)) {
        await backoff(true, op.failure_code);
        continue;
      }
      return op.correlation_id;
    } catch (e) {
      const apiErr = e instanceof AgentApiError ? e : undefined;
      const rotate =
        apiErr &&
        !apiErr.retryable &&
        ((apiErr.status === 409 && apiErr.code === "wallet_busy") ||
          (apiErr.status >= 400 &&
            apiErr.status < 500 &&
            apiErr.code === "provider_rate_limited"));
      const uncertain = apiErr
        ? apiErr.retryable || apiErr.status >= 500
        : e instanceof AgentApiRequestError ||
          (e instanceof Error &&
            ([
              "AgentApiRequestError",
              "TimeoutError",
              "AbortError",
              "TypeError",
              "AgentApiResponseTooLargeError",
            ].includes(e.name) ||
              /timed? ?out|ETIMEDOUT/i.test(e.message)));
      if (!rotate && !uncertain) throw e;
      console.warn("出金请求待核查", diagnostic(e));
      const recovered = await lookup(key);
      if (
        recovered &&
        (!rotate ||
          !refused(
            recovered.status,
            recovered.failure_code,
            recovered.details,
          ) ||
          recovered.failure_code !== apiErr?.code)
      )
        return recovered.correlation_id;
      await backoff(!!rotate, apiErr?.code, apiErr);
    }
  }
}

// 原键索引与单笔状态必须指向同一代理的同一操作。索引滞后时保留原键，等待同步。
export async function lookupWithdrawal(api: AgentApi, s: State, name: string) {
  const key = s.keys[name];
  ensure(
    s.agent &&
      key &&
      !s.payments[name] &&
      /^(invoice|first|second|return-[1-9][0-9]*)$/.test(name),
    "缺少未核实出金的原键。",
  );
  const found = await api.lookupOperations(s.agent, key);
  ensure(
    !found.retired.length && found.data.length === 1,
    "没有唯一的原操作，保留原键。",
  );
  const old = found.data[0];
  const id = old.correlation_id;
  ensure(
    id &&
      (!s.operations[name] || s.operations[name] === id) &&
      old.agent_id === s.agent &&
      old.type === "withdraw",
    "原出金的代理、编号或类型不匹配。",
  );
  const op = await api.getStatus(id);
  ensure(
    op.type === "withdraw" &&
      op.agent_id === s.agent &&
      op.correlation_id === id &&
      op.status === old.status,
    "两次查询的出金身份或状态不一致，保留原键。",
  );
  return { key, id, old, op };
}

// 仅处理用户指定的一笔。查询原键与单笔状态均须证明未执行，退款或部分成功一律不释放。
export async function releaseRefusal(
  api: AgentApi,
  s: State,
  name: string,
  confirm: boolean,
  persist = save,
) {
  checkWithdrawalOpen(s, name);
  ensure(
    confirm && s.grant && s.requestDigests?.[name],
    "缺少明确的重试确认或原操作。",
  );
  const { key, id, old, op } = await lookupWithdrawal(api, s, name);
  const d = op.details;
  // SDK 0.9.8 尚未声明两个供应商布尔字段，必须严格比较 true。
  const never =
    Reflect.get(d, "never_executed") === true ||
    Reflect.get(d, "never_submitted") === true;
  const code = op.failure_code;
  const documented = [
    "wallet_busy",
    "provider_rate_limited",
    "provider_unavailable",
    "route_unavailable",
    "above_max_amount_in",
  ].includes(code ?? "");
  ensure(
    op.status === "FAILED" &&
      old.failure_code === code &&
      (never || documented) &&
      !hasExecutionEvidence(d) &&
      !hasExecutionEvidence(old.details),
    "未证明没有发送，禁止换键。",
  );
  (s.archived ??= []).push({ name, key, id });
  delete s.operations[name];
  delete s.keys[name];
  if (s.retries) delete s.retries[name];
  persist(s);
}

export function destinationHash(...values: unknown[]) {
  return values.find(
    (v): v is Hex => typeof v === "string" && /^0x[\da-fA-F]{64}$/.test(v),
  );
}
// 已验证的回执不会再改写。若目标链哈希尚未同步，只轮询原出金操作，不重发也不反复下载证明。
type WithdrawalStatus = Awaited<ReturnType<AgentApi["getStatus"]>>;
export async function pollDestinationHash(
  api: Pick<AgentApi, "getStatus">,
  original: WithdrawalStatus,
  terms: {
    destination_tx_hash?: unknown;
    settlement_tx_hash?: unknown;
    tx_hash?: unknown;
  },
  attempts: number,
  pause: (ms: number) => Promise<unknown> = sleep,
) {
  let current = original;
  for (let i = 0; i < attempts; i++) {
    ensure(
      current.status === "SUCCESS" &&
        current.type === "withdraw" &&
        current.agent_id === original.agent_id &&
        current.correlation_id === original.correlation_id,
      "刷新到账哈希时操作不符。",
    );
    const tx = destinationHash(
      terms.destination_tx_hash,
      current.details.destination_tx_hash,
      terms.settlement_tx_hash,
      terms.tx_hash,
      current.details.tx_hash,
    );
    if (tx) return tx;
    if (i + 1 < attempts) {
      await pause(4000);
      current = await api.getStatus(original.correlation_id);
    }
  }
  throw new Stop("尚无有效到账哈希，保留原操作编号。");
}

export function transientTileError(err: unknown) {
  return (
    err instanceof Error &&
    (["TimeoutError", "AbortError"].includes(err.name) ||
      /HTTP (404|5\d\d)\b|ETIMEDOUT|timed? ?out/i.test(err.message))
  );
}

// 已收到回执后重新组装核销数据时也可能遇到瓦片同步延迟。
export async function retryTiles<T>(
  read: () => Promise<T>,
  pause: (ms: number) => Promise<unknown> = sleep,
) {
  for (let n = 0; ; n++) {
    try {
      return await read();
    } catch (e) {
      if (n >= 59 || !transientTileError(e)) throw e;
      await pause(4000);
    }
  }
}

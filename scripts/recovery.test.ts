// 写请求、退避和恢复点全部使用内存替身，测试绝不访问真实金库。
import { test } from "node:test";
import { walletErrorCode } from "./wallet-invoice.js";
import { reviewForReturn, returnPlan } from "./return-balance.js";

import assert from "node:assert/strict";
import {
  AgentApiError,
  AgentApiRequestError,
  type AgentApi,
} from "@sealpay/core/node";
import {
  resumeCreation,
  diagnostic,
  waitForSuccess,
  type State,
} from "./runtime.js";
import {
  submitWithdrawal,
  releaseRefusal,
  destinationHash,
  pollDestinationHash,
  transientTileError,
} from "./recovery.js";
const body = {
  asset: "usdt",
  chain: "bsc",
  amount_out: "267",
  max_amount_in: "279",
  recipient: "bob",
  reference: "bill",
  confidential: true as const,
};
const success = {
  agent_id: "demo",
  type: "withdraw",
  correlation_id: "orig",
  status: "SUCCESS",
  details: { request: body },
};
function refusal(code: string, retryable = false) {
  const status = code === "wallet_busy" ? 409 : 429;
  return new AgentApiError(
    status,
    {
      errors: [
        {
          status: String(status),
          code,
          layer: "provider",
          title: "hidden",
          detail: "secret detail",
          source: { pointer: "/request/asset" },
          meta: { retryable, available_at: "2025-01-01T00:00:00Z" },
        },
      ],
      meta: { request_id: "req-1" },
    },
    "hidden",
  );
}
function demo(
  send: () => unknown,
  query: () => unknown = () => ({ data: [], retired: [] }),
) {
  const state: State = {
    agent: "demo",
    grant: "g",
    credential: { token: "fake", commitment: "fake" },
    recipients: [],
    payments: {},
    operations: {},
    keys: {},
    hashes: {},
  };
  const keys: string[] = [],
    waits: number[] = [],
    lookups: string[] = [],
    saved: (string | undefined)[] = [];
  const api = {
    forGrant: () => ({
      withdraw: async (
        _: string,
        b: unknown,
        opt: { idempotencyKey: string },
      ) => {
        assert.deepEqual(b, body);
        keys.push(opt.idempotencyKey);
        assert.equal(saved.at(-1), opt.idempotencyKey);
        return send();
      },
    }),
    lookupOperations: async (_: string, key: string) => {
      lookups.push(key);
      return query();
    },
  } as unknown as AgentApi;
  const run = (b = body) =>
    submitWithdrawal(
      api,
      state,
      "second",
      b,
      (s) => saved.push(s.keys.second),
      async (ms) => {
        waits.push(ms);
      },
    );
  return { run, keys, lookups, waits, saved, state };
}
for (const code of ["wallet_busy", "provider_rate_limited"]) {
  test(code + " 明确拒绝且已记入历史，退避后持久换键", async () => {
    let count = 0;
    const d = demo(
      () => {
        if (!count++) throw refusal(code);
        return success;
      },
      () => ({
        data: [{ ...success, status: "FAILED", failure_code: code }],
        retired: [],
      }),
    );
    assert.equal(await d.run(), "orig");
    assert.equal(new Set(d.keys).size, 2);
    assert.deepEqual(d.saved, [d.keys[0], undefined, d.keys[1]]);
    assert.equal(d.waits[0], code === "wallet_busy" ? 1000 : 10000);
  });
  test(code + " retryable 真值保持原键，先查原请求", async () => {
    let count = 0;
    const d = demo(() => {
      if (!count++) throw refusal(code, true);
      return success;
    });
    assert.equal(await d.run(), "orig");
    assert.equal(d.keys.length, 2);
    assert.equal(new Set([...d.keys, ...d.lookups]).size, 1);
  });
}
test("响应丢失和重启均先找原操作，拒绝换收款人及更换授权", async () => {
  const d = demo(
    () => {
      throw new DOMException("timeout", "TimeoutError");
    },
    () => ({ data: [success], retired: [] }),
  );
  assert.equal(await d.run(), "orig");
  assert.equal(await d.run(), "orig");
  assert.equal(d.keys.length, 1);
  assert.deepEqual(d.lookups, [d.keys[0], d.keys[0]]);
  await assert.rejects(d.run({ ...body, recipient: "wrong" }), /不匹配/);
  d.state.grant = "other";
  await assert.rejects(d.run(), /不匹配/);
});
test("超时且查不到记录，使用完全相同的键和请求重放", async () => {
  let count = 0;
  const d = demo(() => {
    if (!count++) throw new Error("ETIMEDOUT");
    return success;
  });
  assert.equal(await d.run(), "orig");
  assert.equal(d.keys[0], d.keys[1]);
  assert.equal(d.keys[0], d.lookups[0]);
});
test("重试上限为五次，多条或已归档的响应不发第二次", async () => {
  const d = demo(() => {
    throw refusal("wallet_busy");
  });
  await assert.rejects(d.run(), /重试次数/);
  assert.equal(d.keys.length, 6);
  assert.equal(d.waits.length, 5);
  for (const result of [
    { data: [success, success], retired: [] },
    { data: [], retired: ["old"] },
  ]) {
    const x = demo(
      () => {
        throw new Error("timeout");
      },
      () => result,
    );
    await assert.rejects(x.run(), /已归档/);
    assert.equal(x.keys.length, 1);
  }
});
test("UNCERTAIN 轮询至终态，FAILED 停止", async () => {
  const sequence = ["UNCERTAIN", "PROCESSING", "SUCCESS", "FAILED"];
  const api = {
    getStatus: async () => ({ ...success, status: sequence.shift() }),
  } as unknown as AgentApi;
  assert.equal(
    (await waitForSuccess(api, "orig", async () => {})).status,
    "SUCCESS",
  );
  await assert.rejects(waitForSuccess(api, "orig"), /FAILED/);
});
test("仅待签状态提交一次，不重签已处理或已过期的创建单", async () => {
  for (const initial of [
    "PENDING_SIGNATURE",
    "PROCESSING",
    "SUCCESS",
    "onboarding_expired",
    "intent_expired",
  ]) {
    let submitted = 0,
      reads = 0;
    const expired = initial.endsWith("expired");
    const api = {
      getStatus: async () => ({
        ...success,
        type: "agent_create",
        status: reads++ ? "SUCCESS" : expired ? "FAILED" : initial,
        failure_code: initial,
      }),
      submitIntent: async () => {
        submitted++;
      },
    } as unknown as AgentApi;
    const result = resumeCreation(api, {
      agent: "demo",
      operations: { create: "orig" },
      accepted: "ok",
      signed: "{}",
      keys: {},
      recipients: [],
      hashes: {},
      payments: {},
    });
    if (expired) await assert.rejects(result, /过期/);
    else assert.equal((await result).status, "SUCCESS");
    assert.equal(submitted, initial === "PENDING_SIGNATURE" ? 1 : 0);
  }
});
test("排障字段、跨链哈希回退与瓦片错误分类", () => {
  const info = diagnostic(refusal("wallet_busy"));
  assert.equal("requestId" in info && info.requestId, "req-1");
  assert.deepEqual("pointer" in info && info.pointer, ["/request/asset"]);
  assert.doesNotMatch(JSON.stringify(info), /hidden|secret|detail/);
  const valid = "0x" + "a".repeat(64);
  assert.equal(
    destinationHash(
      "bad",
      undefined,
      "0x" + "g".repeat(64),
      valid,
      "0x" + "b".repeat(64),
    ),
    valid,
  );
  assert.equal(destinationHash("0x123"), undefined);
  for (const code of [404, 500, 502, 503, 599])
    assert(
      transientTileError(new Error("Failed to fetch log tile HTTP " + code)),
    );
  assert(transientTileError(new DOMException("time", "TimeoutError")));
  for (const text of [
    "HTTP 403",
    "Merkle proof invalid",
    "Invalid hash tile length",
  ])
    assert(!transientTileError(new Error(text)));
});

test("第一版策略只读比对，拒绝未同步、切换版本、预算或白名单变化", async () => {
  const { reviewPolicy } = await import("./policy-review.js");
  const { policyFor } = await import("./runtime.js");
  const s = demo(() => success).state;
  s.recipients = [1, 2, 3].map(
    (i) => ("0x" + String(i).repeat(40)) as import("viem").Address,
  );
  s.ownerId = "demo.near";
  s.expires = new Date(Date.now() + 60000).toISOString();
  const original = policyFor(s.recipients);
  const view = {
    revision: 1,
    status: "APPLIED",
    provider_policy_synced: true,
    policy: structuredClone(original),
  };
  const api = { getPolicy: async () => view } as unknown as AgentApi;
  const check = () => reviewPolicy(api, s, original);
  await check();
  view.revision = 2;
  await assert.rejects(check());
  view.revision = 1;
  view.provider_policy_synced = false;
  await assert.rejects(check());
  view.provider_policy_synced = true;
  view.policy.budget.monthly_usd = "70";
  await assert.rejects(check());
  view.policy.budget.monthly_usd = "71";
  view.policy.destinations.list.pop();
  await assert.rejects(check());
});

test("瓦片同步按四秒重试，验证失败立即抛出", async () => {
  const { retryTiles } = await import("./recovery.js");
  const waits: number[] = [];
  const pause = async (ms: number) => waits.push(ms);
  let count = 0;
  const result = await retryTiles(async () => {
    if (!count++) throw new Error("log tile HTTP 404");
    if (count === 2) throw new Error("log tile HTTP 503");
    return "ok";
  }, pause);
  assert.equal(result, "ok");
  await assert.rejects(
    retryTiles(async () => {
      throw new Error("Invalid proof");
    }, pause),
  );
  assert.deepEqual(waits, [4000, 4000]);
});

test("SDK 包装的网络错误即使沿用底层名称也能找回操作", async () => {
  const d = demo(
    () => {
      throw new AgentApiRequestError(new Error("connection closed"), "hidden");
    },
    () => ({ data: [success], retired: [] }),
  );
  assert.equal(await d.run(), "orig");
  assert.equal(d.lookups.length, 1);
  assert.equal(d.keys.length, 1);
});

test("人工恢复必须以唯一的原键查到未执行终态，重启不会重复支付或扩大原请求", async () => {
  for (const [code, proof, allowed] of [
    ["above_max_amount_in", { never_executed: true }, true],
    ["above_max_amount_in", { never_submitted: true }, true],
    ["above_max_amount_in", {}, true],
    ["above_max_amount_in", { destination_tx_hash: "existing" }, false],
    ["wallet_busy", {}, true],
    ["provider_rate_limited", {}, true],
    ["provider_unavailable", {}, true],
    ["route_unavailable", {}, true],
    ["insufficient_balance", {}, false],
    ["unexpected", {}, false],
    ["provider_unavailable", { tx_hash: "existing" }, false],
    ["wallet_busy", { partial_failure: true }, false],
  ] as const) {
    const d = demo(() => success);
    await d.run();
    const prior = {
      ...success,
      status: "FAILED",
      failure_code: code,
      details: { request: body, ...proof },
    };
    const api = {
      lookupOperations: async () => ({ data: [prior], retired: [] }),
      getStatus: async () => prior,
    } as unknown as AgentApi;
    const s = structuredClone(d.state);
    s.operations.second = "orig";
    s.retries = { second: 5 };
    const reset = (confirm: boolean) =>
      releaseRefusal(api, s, "second", confirm, () => {});
    await assert.rejects(reset(false));
    if (!allowed) {
      await assert.rejects(reset(true));
      assert(s.keys.second);
      continue;
    }
    await reset(true);
    assert(!s.keys.second && !s.operations.second && !s.retries.second);
    assert.equal(s.archived?.length, 1);
    await assert.rejects(reset(true));
    await assert.rejects(
      submitWithdrawal(
        api,
        s,
        "second",
        { ...body, amount_out: "999" },
        () => {},
      ),
      /不匹配/,
    );
  }
});

test("拒绝码与部分成交证据矛盾时不能自动换键", async () => {
  const d = demo(() => ({
    ...success,
    status: "FAILED",
    failure_code: "wallet_busy",
    details: { partial_failure: true },
  }));
  assert.equal(await d.run(), "orig");
  assert.equal(d.keys.length, 1);
  assert.equal(d.waits.length, 0);
});

const merchant = "0x1111111111111111111111111111111111111111";
function pendingWithdrawal(status: string, code: string | null = null) {
  const s = demo(() => success).state;
  s.recipients = [merchant];
  s.hashes.fund = "0x11";
  s.keys.invoice = "original-key";
  s.requestDigests = { invoice: "original-digest" };
  const result = { ...success, status, failure_code: code };
  const index = {
    data: status === "MISSING" ? [] : [result],
    retired: [] as string[],
  };
  const latest = { ...result };
  const api = {
    lookupOperations: async (agent: string, key: string) => {
      assert.equal(agent, s.agent);
      assert.equal(key, "original-key");
      return index;
    },
    getStatus: async (id: string) => {
      assert.equal(id, result.correlation_id);
      return latest;
    },
  } as unknown as AgentApi;
  return { s, api, index, latest };
}

// 使用独立副本验证两条互斥路径。不得把失败或退款自动等同于没有发送过。
for (const [status, code, retry, archive] of [
  ["FAILED", "above_max_amount_in", true, true],
  ["FAILED", null, false, true],
  ["FAILED", "unknown_failure", false, true],
  ["REFUNDED", null, false, true],
  ["SUCCESS", null, false, true],
  ["UNCERTAIN", null, false, false],
  ["PROCESSING", null, false, false],
  ["NEEDS_REVIEW", null, false, false],
  ["QUEUED", null, false, false],
  ["MISSING", null, false, false],
] as const) {
  test("换键与取回分离 " + status + " " + (code ?? ""), async () => {
    const { s, api } = pendingWithdrawal(status, code);
    const original = structuredClone(s);
    const copy = structuredClone(s);
    const release = () => releaseRefusal(api, copy, "invoice", true, () => {});
    if (retry) {
      await release();
      assert(!copy.keys.invoice);
      assert.deepEqual(copy.requestDigests, s.requestDigests);
    } else {
      await assert.rejects(release());
      assert.deepEqual(copy, original);
    }
    const writes: State[] = [];
    const review = (confirm?: string) =>
      reviewForReturn(api, s, 1, confirm, (updated) =>
        writes.push(structuredClone(updated)),
      );
    const plan = () => returnPlan(s, 1, "1", merchant);
    assert.throws(plan);
    await assert.rejects(review());
    await assert.rejects(review("first:" + status));
    assert.deepEqual(s, original);
    assert.equal(writes.length, 0);
    if (!archive) {
      await assert.rejects(review("invoice:" + status));
      assert.deepEqual(s, original);
      assert.throws(plan);
      assert.equal(writes.length, 0);
      return;
    }
    await review("invoice:" + status);
    assert.equal(writes.length, 1);
    const saved = writes[0];
    assert.deepEqual(saved.archived, [
      {
        name: "invoice",
        key: "original-key",
        id: "orig",
        returnStatus: status,
      },
    ]);
    assert.deepEqual(saved.payments, {});
    assert.deepEqual(saved.keys, original.keys);
    assert.equal(saved.operations.invoice, "orig");
    assert.equal(returnPlan(saved, 1, "1", merchant).name, "return-1");
    assert.throws(() => returnPlan(saved, 1, "1", "other"));
    await assert.rejects(
      releaseRefusal(api, saved, "invoice", true, () => {}),
      /归档/,
    );
    await assert.rejects(
      submitWithdrawal(api, saved, "invoice", body, () => {}),
      /归档/,
    );
    saved.keys.invoice = "another";
    assert.throws(() => returnPlan(saved, 1, "1", merchant), /不一致/);
  });
}

test("查回有冲突、退役记录或接口超时，拒绝归档和换键且不落盘", async () => {
  for (const mutate of [
    ({ latest }) => (latest.agent_id = "other"),
    ({ latest }) => (latest.status = "UNCERTAIN"),
    ({ latest }) => (latest.correlation_id = "other"),
    ({ latest }) => (latest.type = "deposit"),
    ({ s }) => (s.operations.invoice = "other"),
    ({ index }) => index.retired.push("retired"),
    ({ index }) => index.data.push(index.data[0]),
    ({ api }) =>
      (api.getStatus = async () => {
        throw new Error("timeout");
      }),
  ] satisfies ((x: ReturnType<typeof pendingWithdrawal>) => unknown)[]) {
    const item = pendingWithdrawal("FAILED", "above_max_amount_in");
    mutate(item);
    const { api, s } = item;
    const before = structuredClone(s);
    let writes = 0;
    const persist = () => {
      writes++;
    };
    await assert.rejects(reviewForReturn(api, s, 1, "invoice:FAILED", persist));
    await assert.rejects(releaseRefusal(api, s, "invoice", true, persist));
    assert.deepEqual(s, before);
    assert.equal(writes, 0);
  }
});

test("取回退款后须明确归档旧序号，重启后只能使用下一个序号", async () => {
  const { s, api } = pendingWithdrawal("REFUNDED");
  delete s.keys.invoice;
  const first = returnPlan(s, 1, "1", merchant);
  s.returns = { [first.name]: first.entry };
  s.keys[first.name] = "original-key";
  await reviewForReturn(api, s, 1, undefined, () => {});
  assert.deepEqual(returnPlan(s, 1, "1", merchant), first);
  await assert.rejects(
    reviewForReturn(api, s, 2, undefined, () => {}),
    /return-1:REFUNDED/,
  );
  await reviewForReturn(api, s, 0, "return-1:REFUNDED", () => {});
  assert.throws(() => returnPlan(s, 1, "1", merchant));
  assert.equal(returnPlan(s, 2, "1", merchant).name, "return-2");
});

test("出金状态打印受限失败码，不带上游正文、令牌或详情", async () => {
  for (const code of [
    "above_max_amount_in",
    "wallet_busy",
    "ngt_hidden",
    "secret",
    "err with spaces",
    "x".repeat(90),
  ]) {
    const { api, latest } = pendingWithdrawal("FAILED", code);
    Object.assign(latest, { message: "secret", details: { token: "hidden" } });
    await assert.rejects(waitForSuccess(api, "orig"), (e: Error) => {
      const expected = ["above_max_amount_in", "wallet_busy"].includes(code)
        ? code
        : "REDACTED";
      assert.equal(
        e.message,
        "操作暂停，保留原幂等键并核查状态 FAILED，failure_code=" + expected,
      );
      return true;
    });
  }
});

test("服务端错误仅转换为预定义钱包提示码", () => {
  assert.equal(
    walletErrorCode(refusal("above_max_amount_in")),
    "QUOTE_OVER_CAP",
  );
  assert.equal(
    walletErrorCode(refusal("route_unavailable")),
    "ROUTE_UNAVAILABLE",
  );
  assert.equal(walletErrorCode(refusal("grant_revoked")), "GRANT_INVALID");
  assert.equal(
    walletErrorCode(refusal("secret-upstream")),
    "AGENT_CHECK_FAILED",
  );
});

test("多笔出金逐项核对，确认不全或最后一笔仍在途时不允许部分归档", async () => {
  const { s } = pendingWithdrawal("FAILED");
  s.keys.first = "other-key";
  const one = { ...success, status: "FAILED" };
  const two = { ...success, status: "PROCESSING", correlation_id: "other" };
  const api = {
    lookupOperations: async (_: string, key: string) => ({
      data: [key === "original-key" ? one : two],
      retired: [],
    }),
    getStatus: async (id: string) => (id === one.correlation_id ? one : two),
  } as unknown as AgentApi;
  const before = structuredClone(s);
  const writes: State[] = [];
  const run = (confirm: string) =>
    reviewForReturn(api, s, 0, confirm, (next) =>
      writes.push(structuredClone(next)),
    );
  const all = "invoice:FAILED,first:REFUNDED";
  await assert.rejects(run(all), /明确终态/);
  two.status = "REFUNDED";
  await assert.rejects(run("invoice:FAILED"), /invoice:FAILED,first:REFUNDED/);
  await assert.rejects(
    run("invoice:FAILED,first:FAILED"),
    /invoice:FAILED,first:REFUNDED/,
  );
  assert.deepEqual(s, before);
  assert.equal(writes.length, 0);
  await run(all);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].archived?.length, 2);
  assert.equal(returnPlan(writes[0], 1, "1", merchant).name, "return-1");
});

test("到账哈希迟到时只查原操作，超出次数后停止，已有有效证据时不轮询", async () => {
  const hash = "0x" + "ab".repeat(32);
  const op = success as unknown as Parameters<typeof pollDestinationHash>[1];
  const waits: number[] = [];
  const pause = async (ms: number) => waits.push(ms);
  let reads = 0;
  const api = {
    getStatus: async (id: string) => {
      assert.equal(id, "orig");
      if (++reads === 2)
        return { ...success, details: { destination_tx_hash: hash } };
      return success;
    },
  } as unknown as Pick<AgentApi, "getStatus">;
  assert.equal(
    await pollDestinationHash(api, op, { destination_tx_hash: hash }, 3, pause),
    hash,
  );
  assert.equal(reads, 0);
  assert.equal(
    await pollDestinationHash(api, op, { tx_hash: "0x12" }, 3, pause),
    hash,
  );
  assert.deepEqual(waits, [4000, 4000]);
  await assert.rejects(
    pollDestinationHash(api, op, {}, 2, pause),
    /尚无有效到账哈希/,
  );
  assert.equal(reads, 3);
});
test("刷新到账哈希时拒绝其他代理、操作、类型或状态，即使返回合法哈希", async () => {
  const op = success as unknown as Parameters<typeof pollDestinationHash>[1];
  for (const patch of [
    { agent_id: "other" },
    { correlation_id: "other" },
    { type: "deposit" },
    { status: "UNCERTAIN" },
  ]) {
    const api = {
      getStatus: async () => ({
        ...success,
        ...patch,
        details: { tx_hash: "0x" + "ab".repeat(32) },
      }),
    } as unknown as Pick<AgentApi, "getStatus">;
    await assert.rejects(
      pollDestinationHash(api, op, {}, 2, async () => {}),
      /刷新到账哈希时操作不符/,
    );
  }
});

// 离线回归，所有密钥仅在进程内临时生成，网络响应使用独立算出的测试树。
import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { ownerKey, signCreation, matchesPolicy } from "./node-agent.js";
import {
  authenticate1ClickWithErc191,
  buildAntiCorrelationPayrollPlan,
  buildVersionedNonce,
  computeInclusionRootLocal,
  fetchInclusionProofFromTiles,
  parseAndHashAuditOpening,
  readCommitment,
  verifyNearAgentTeeLive,
  verifyWitnessEnvelope,
  buildVerifiedReceiptBundle,
  NEAR_LOG_ORIGIN,
} from "./index.js";

test("条目瓦片保留大端长度，拒绝截断与伪造长度", () => {
  const bytes = new Uint8Array([
    0,
    32,
    ...new Uint8Array(32),
    0,
    32,
    ...new Uint8Array(32).fill(5),
  ]);
  assert.deepEqual(readCommitment(bytes, 1), new Uint8Array(32).fill(5));
  assert.throws(() => readCommitment(bytes.slice(1), 0));
  bytes[35] = 30;
  assert.throws(() => readCommitment(bytes, 1));
});

test("跨瓦片的 777 叶非满树，首尾及边界节点均重建正确的根", async (t) => {
  const leaves = Array.from({ length: 777 }, (_, i) =>
    sha256(Uint8Array.of(0, i >> 8, i & 255)),
  );
  function root(nodes: Uint8Array[]): Uint8Array {
    if (nodes.length === 1) return nodes[0];
    const split = 2 ** Math.floor(Math.log2(nodes.length - 1));
    return sha256(
      Uint8Array.of(
        1,
        ...root(nodes.slice(0, split)),
        ...root(nodes.slice(split)),
      ),
    );
  }
  const upper = [0, 256, 512].map((i) => root(leaves.slice(i, i + 256)));
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const match = /tile\/(\d+)\/(\d+)(?:\.p\/(\d+))?$/.exec(input)!;
    const row = match[1] === "1" ? upper : leaves;
    const begin = Number(match[2]) * 256;
    return new Response(
      Buffer.concat(row.slice(begin, begin + Number(match[3] || 256))),
    );
  });
  const expected = "0x" + bytesToHex(root(leaves));
  for (const i of [0, 255, 256, 511, 512, 767, 768, 776]) {
    const proof = await fetchInclusionProofFromTiles(BigInt(i), 777n);
    assert.equal(
      computeInclusionRootLocal(BigInt(i), 777n, leaves[i], proof),
      expected,
    );
    assert.throws(() =>
      computeInclusionRootLocal(BigInt(i), 777n, leaves[i], proof.slice(1)),
    );
  }
});

test("Witness 重放随机挑战、错误来源和额外原像字段均拒绝", async () => {
  const payload =
    '{"nonce":"de83984700f6399689e862a744eddb30d6c66182712b753db3b1497acf9c7811","checkpoint":"api.agentsonintents.com/log\\n23974\\nj0/jzz/cYpJzRjDU3xz1JhYz/nosmbZOgHNw+h2PYM0=\\n"}';
  const signature =
    "qaXA4iDf8mzDlrElq9mZCMyqVZWUZor1pnE2oH2/Kl72GeG5pFcn0YSwriawt5JctMn4w/mFMwpHeAlEzOWCAw==";
  assert.throws(
    () => verifyWitnessEnvelope(payload, signature, "0".repeat(64)),
    /nonce/,
  );
  const fields = {
    action: "execute.receipt",
    createdAt: "2026-12-30T07:00:00Z",
    evidenceHash: bytesToHex(sha256("{}")),
    resourceId: "test",
    salt: Buffer.alloc(32).toString("base64"),
  };
  const prefix = "near-intents-agent-api/audit/v1\n";
  assert.throws(
    () =>
      parseAndHashAuditOpening(
        prefix + JSON.stringify({ ...fields, extra: "x" }),
        "{}",
      ),
    /canonical/,
  );
  await assert.rejects(
    buildVerifiedReceiptBundle({
      version: 1,
      origin: NEAR_LOG_ORIGIN + "x",
      leaf_index: "1",
      opening: "",
      terms: "",
    }),
    /header/,
  );
});

test("缺失 Witness 检查点与跳过 DCAP 不能得到完整验证", async (t) => {
  const nonce = "11".repeat(32);
  const quote = Buffer.alloc(640);
  quote.set([4, 0, 2, 0, 129, 0, 0, 0], 4);
  const key = "test+00000000+" + Buffer.alloc(33).toString("base64");
  const report = bytesToHex(sha256(new Uint8Array(96))) + nonce;
  quote.set(Buffer.from(report, "hex"), 572);
  const compose = '{"key_provider":"kms","gateway_enabled":false}';
  t.mock.method(globalThis, "fetch", async (url: string) =>
    url.includes("/tee/witness")
      ? new Response(null, { status: 404 })
      : Response.json(
          url.endsWith("/info")
            ? {
                app_compose: compose,
                compose_hash: bytesToHex(sha256(compose)),
              }
            : {
                attestation: quote.toString("hex"),
                request_nonce: nonce,
                report_data: report,
                signing_address: "00".repeat(64),
                log_key: key,
                notary_key: key,
                tls_cert_fingerprint: "00".repeat(32),
              },
        ),
  );
  const result = await verifyNearAgentTeeLive({
    nonceHex: nonce,
    verifyDcapChain: false,
  });
  assert.equal(result.allCoreChecksPassed, false);
  assert.equal(result.checks.length, 7);
  assert.equal(result.checks.filter((c) => c.passed).length, 5);
});

test("Owner 仅授权单一无附带转账的策略委托", () => {
  const signer = ownerKey();
  assert.equal(signer.owner.account_id.length, 64);
  const action = {
    type: "FunctionCall" as const,
    params: {
      methodName: "store_wallet_policy",
      args: {},
      gas: "100000000000000",
      deposit: "0",
    },
  };
  const intent = {
    standard: "nep366" as const,
    payload: { receiverId: "outlayer.near", actions: [action] },
  };
  const sign = () => signCreation(intent, signer, { nonce: 10n, height: 200n });
  assert.ok(sign().signed_delegate);
  action.params.deposit = "1";
  assert.throws(sign);
  const approve = {
    depositYocto: 17070000000000000000000n,
    maxGas: 100000000000000n,
  };
  const signWithDeposit = () =>
    signCreation(intent, signer, { nonce: 10n, height: 200n }, approve);
  assert.throws(signWithDeposit);
  action.params.deposit = approve.depositYocto.toString();
  assert.throws(sign);
  assert.ok(signWithDeposit().signed_delegate);
  action.params.gas = (approve.maxGas + 1n).toString();
  assert.throws(signWithDeposit);
  action.params.gas = approve.maxGas.toString();
  action.params.deposit = (approve.depositYocto + 1n).toString();
  assert.throws(signWithDeposit);
  action.params.deposit = "0";
  intent.payload.actions.push(action);
  assert.throws(sign);
});

test("白名单和独立引用随排程生成，预算及授权变动会被发现", () => {
  const a = {
    label: "A",
    address: "0x1111111111111111111111111111111111111111" as const,
    amountUsdt: 2.13,
  };
  const b = {
    label: "B",
    address: "0x2222222222222222222222222222222222222222" as const,
    amountUsdt: 2.6,
  };
  const plan = buildAntiCorrelationPayrollPlan([a, b], {
    minDelaySec: 30,
    maxDelaySec: 30,
  });
  assert.deepEqual(
    plan.items.map((p) => p.delaySeconds),
    [30, 60],
  );
  assert.notEqual(plan.items[0].reference, plan.items[1].reference);
  const policy = plan.recommendedAgentPolicy;
  assert.ok(
    !matchesPolicy({ ...policy, actions: ["withdraw", "swap"] }, policy),
  );
  assert.ok(
    !matchesPolicy(
      { ...policy, budget: { ...policy.budget, daily_usd: "100" } },
      policy,
    ),
  );
  assert.throws(() => buildAntiCorrelationPayrollPlan([a, a]));
  assert.throws(() =>
    buildAntiCorrelationPayrollPlan([{ ...a, amountUsdt: 1e-8 }]),
  );
});

test("1Click 用 signedData 包裹签名并归一化 v，随机数含动态盐与小端纳秒截止时间", async (t) => {
  const deadline = Date.now() + 300000;
  const nonce = Buffer.from(
    buildVersionedNonce(Uint8Array.of(1, 2, 3, 4), deadline),
    "base64",
  );
  assert.equal(nonce.subarray(5, 9).toString("hex"), "01020304");
  assert.equal(nonce.readBigUInt64LE(9), BigInt(deadline) * 1_000_000n);
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.deepEqual(body, {
      signedData: {
        standard: "erc191",
        payload: "{}",
        signature: "secp256k1:" + "1".repeat(65),
      },
    });
    return Response.json({ accessToken: "mock" });
  });
  await authenticate1ClickWithErc191("{}", `0x${"00".repeat(64)}1b`);
});

test("策略忽略顺序和空默认值，仍严格阻止扩权与提额", () => {
  const plan = buildAntiCorrelationPayrollPlan(
    [3, 1, 2].map((n, i) => ({
      label: String(n),
      address: ("0x" + String(n).repeat(40)) as `0x${string}`,
      amountUsdt: [2, 2.13, 2.6][i],
    })),
    { preserveOrder: true },
  );
  const p = plan.recommendedAgentPolicy;
  const token = p.assets[0];
  const list = p.destinations.list;
  assert.deepEqual(
    list.map((d) => d.address[2]),
    ["1", "2", "3"],
  );
  assert.equal(p.max_actions_per_hour, 3);
  assert.equal(p.limits.per_transaction[token], "2720000000000000000");
  assert.equal(p.limits.daily[token], "7000000000000000000");
  assert.equal(plan.items[2].maxAmountInAtomic, "2680000000000000000");
  const defaults = {
    ...p,
    schedule: undefined,
    limits: { ...p.limits, hourly: {}, monthly: undefined },
    limit_order: { max_deviation_bps: 100 },
    destinations: { ...p.destinations, list: [...list].reverse() },
  };
  assert(matchesPolicy(defaults, p));
  for (const diff of [
    { limit_order: { max_deviation_bps: 101 } },
    { actions: ["withdraw", "limit_order"] as ["withdraw", "limit_order"] },
    { destinations: { ...p.destinations, list: [...list, list[0]] } },
    { limits: { ...p.limits, daily: { [token]: "9000000000000000001" } } },
    { max_actions_per_hour: 9 },
    { assets: "any" as const },
    { confidential: false },
    { timelock_ms: 1 },
  ])
    assert(!matchesPolicy({ ...defaults, ...diff }, p));
  const order = {
    ...p,
    actions: ["limit_order" as const, "withdraw" as const],
  };
  assert(
    !matchesPolicy(
      { ...order, limit_order: { max_deviation_bps: 100 } },
      order,
    ),
  );
  assert(
    matchesPolicy({ ...order, actions: ["withdraw", "limit_order"] }, order),
  );
});

test("1Click 请求统一 12 秒超时，透传业务原因并屏蔽认证信息", async (t) => {
  const {
    fetchLiveBscDryQuote,
    fetchCurrentIntentsSalt,
    fetch1ClickConfidentialBalances,
  } = await import("./oneclick.js");
  const deadlines: number[] = [];
  const timer = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    return timer(ms);
  });
  let message = "Route is unavailable";
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    assert(init.signal instanceof AbortSignal);
    return Response.json({ message }, { status: 400 });
  });
  await assert.rejects(
    fetchLiveBscDryQuote({ amountAtomic: "1", recipient: "demo" }),
    /Route is unavailable/,
  );
  await assert.rejects(fetchCurrentIntentsSalt(), /HTTP 400/);
  await assert.rejects(
    authenticate1ClickWithErc191("{}", `0x${"00".repeat(64)}1b`),
    /Route is unavailable/,
  );
  message = "Bearer secret-value";
  await assert.rejects(
    fetch1ClickConfidentialBalances("fake"),
    (e: Error) =>
      !e.message.includes("secret-value") && e.message.includes("400"),
  );
  assert.deepEqual(deadlines, [12000, 12000, 12000, 12000]);
});

test("DCAP 证书服务挂起时终止等待，正常结果不受影响", async () => {
  const { collateralDeadline } = await import("./tee.js");
  assert.equal(await collateralDeadline(Promise.resolve("ready")), "ready");
  await assert.rejects(
    collateralDeadline(new Promise(() => {}), 10),
    /timeout/,
  );
});

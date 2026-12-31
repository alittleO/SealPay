// 仅用于 Node 脚本。钱包、授权、合作方凭证不能从浏览器入口导出。
import { KeyPair, keyToImplicitAddress } from "@near-js/crypto";
import {
  actionCreators,
  DelegateAction,
  Signature,
  SignedDelegate,
  encodeDelegateAction,
  encodeSignedDelegate,
} from "@near-js/transactions";
import { sha256 } from "@noble/hashes/sha256";
import { Agent } from "undici";
import { checkServerIdentity } from "node:tls";
import { X509Certificate, createHash } from "node:crypto";
import type { TeeVerificationReport } from "./tee.js";
import { publicRead } from "./public-read.js";
import { AGENT_API_BASE_URL, NEAR_MAINNET_RPC_URL } from "./constants.js";
import type {
  GenerateIntentResponse,
  Policy,
} from "@near-intents-agent-api/sdk";
import { isDeepStrictEqual } from "node:util";
export {
  createAgentApi,
  createGrantCredential,
  createIdempotencyKey,
  verifyAgentCreateIntent,
  AgentApiError,
  AgentApiRequestError,
  parseReceiptTerms,
  type AgentApi,
  type ExecutionDetails,
  type Policy,
} from "@near-intents-agent-api/sdk";

export function ownerKey(secret?: string, accountId?: string) {
  if (secret && !secret.startsWith("ed25519:"))
    throw new Error("Invalid owner key type");
  const key = secret
    ? KeyPair.fromString(secret as `ed25519:${string}`)
    : KeyPair.fromRandom("ed25519");
  const pub = key.getPublicKey();
  return {
    key,
    owner: {
      type: "near" as const,
      account_id: accountId || keyToImplicitAddress(pub),
      public_key: pub.toString(),
    },
  };
}

// 主网代付只负责执行手续费。新生成的隐式账户仍需在链上拥有有效全权密钥。
export async function accessKey(owner: ReturnType<typeof ownerKey>["owner"]) {
  const response = await fetch(NEAR_MAINNET_RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "query",
      params: {
        request_type: "view_access_key",
        finality: "final",
        account_id: owner.account_id,
        public_key: owner.public_key,
      },
    }),
  });
  if (!response.ok) throw new Error("NEAR RPC offline");
  const result = (await response.json()).result;
  if (
    result?.permission !== "FullAccess" ||
    !Number.isSafeInteger(result.nonce) ||
    !Number.isSafeInteger(result.block_height)
  )
    return null;
  return { nonce: BigInt(result.nonce), height: BigInt(result.block_height) };
}

// 比对完整本地策略，不因 API 在预览中增加权限而自动签名。
export function matchesPolicy(
  actual: Policy | null | undefined,
  policy: Policy,
) {
  if (!actual) return false;
  // 仅忽略传输层省略的字段、空额度字典以及禁用限价单时的服务默认参数。
  // 保留重复项、未知权限和 null，不能用集合去重掩盖策略差异。
  const canonical = (v: unknown): unknown => {
    if (Array.isArray(v))
      return v.map(canonical).sort((a, b) => {
        const left = JSON.stringify(a),
          right = JSON.stringify(b);
        return left < right ? -1 : left > right ? 1 : 0;
      });
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, val]) => val !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, val]) => [k, canonical(val)]),
    );
  };
  const normalize = (value: Policy) => {
    const out = canonical(value) as Policy;
    if (out.limits && typeof out.limits === "object") {
      for (const k of [
        "per_transaction",
        "hourly",
        "daily",
        "monthly",
      ] as const)
        if (isDeepStrictEqual(out.limits[k], {})) delete out.limits[k];
    }
    if (
      Array.isArray(out.actions) &&
      !out.actions.includes("limit_order") &&
      isDeepStrictEqual(out.limit_order, { max_deviation_bps: 100 })
    )
      delete out.limit_order;
    return out;
  };
  return isDeepStrictEqual(normalize(actual), normalize(policy));
}

// 按 NEP-366/461 序列化，限制唯一的策略方法、合约和附带金额。
export function signCreation(
  intent: GenerateIntentResponse["intent"],
  signer: ReturnType<typeof ownerKey>,
  access: { nonce: bigint; height: bigint },
  approved?: { depositYocto: bigint; maxGas: bigint },
) {
  if (
    intent.standard !== "nep366" ||
    intent.payload.receiverId !== "outlayer.near" ||
    intent.payload.actions.length !== 1
  )
    throw new Error("Unexpected delegated action");
  const action = intent.payload.actions[0];
  const { methodName, args, gas, deposit } = action.params;
  if (
    action.type !== "FunctionCall" ||
    methodName !== "store_wallet_policy" ||
    // 默认只允许零附款。存储附款不是代付 Gas，必须按本次独立确认的数量精确匹配。
    !/^\d+$/.test(deposit) ||
    BigInt(deposit) !== (approved?.depositYocto ?? 0n) ||
    !/^\d+$/.test(gas) ||
    BigInt(gas) <= 0n ||
    BigInt(gas) > (approved?.maxGas ?? 300_000_000_000_000n) ||
    BigInt(gas) > 300_000_000_000_000n
  )
    throw new Error("Unexpected method, deposit or gas");
  const publicKey = signer.key.getPublicKey();
  const delegateAction = new DelegateAction({
    senderId: signer.owner.account_id,
    receiverId: intent.payload.receiverId,
    actions: [
      actionCreators.functionCall(
        methodName,
        args,
        BigInt(gas),
        BigInt(deposit),
      ),
    ],
    nonce: access.nonce + 1n,
    maxBlockHeight: access.height + 600n,
    publicKey,
  });
  const signed = signer.key.sign(sha256(encodeDelegateAction(delegateAction)));
  const signature = new Signature({
    keyType: publicKey.keyType,
    data: signed.signature,
  });
  return {
    ...intent,
    signed_delegate: Buffer.from(
      encodeSignedDelegate(new SignedDelegate({ delegateAction, signature })),
    ).toString("base64"),
  };
}

// 连接先做系统证书链与主机名检查，再核对 TDX 报告中的 TLS 公钥摘要。
// 合作方凭证和授权令牌只能经该连接发送。禁止携带凭证跳转到其他主机。
export async function pinnedAgentTransport<T>(
  report: TeeVerificationReport,
  task: (fetcher: typeof fetch) => Promise<T>,
) {
  if (!report.allCoreChecksPassed) throw new Error("Attestation failed");
  const dispatcher = new Agent({
    connect: {
      maxCachedSessions: 0,
      checkServerIdentity(host, cert) {
        const error = checkServerIdentity(host, cert);
        if (error) return error;
        const spki = new X509Certificate(cert.raw).publicKey.export({
          type: "spki",
          format: "der",
        });
        if (
          createHash("sha256").update(spki).digest("hex") !==
          report.tlsCertFingerprint
        )
          return new Error("TLS key mismatch");
      },
    },
  });
  const pinned: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== AGENT_API_BASE_URL)
      throw new Error("Unexpected API origin");
    const params = { ...init, dispatcher, redirect: "error" as const };
    return fetch(input, params);
  };
  try {
    const response = await publicRead(AGENT_API_BASE_URL + "/tee/info", pinned);
    if (
      !response.ok ||
      (await response.json()).compose_hash !== report.composeHash
    )
      throw new Error("Deployment changed");
    return await task(pinned);
  } finally {
    await dispatcher.close();
  }
}

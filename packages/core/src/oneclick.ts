// 开放式 1Click ERC-191 自助隐私余额认证与实时报价模块
// 关键避坑：每次必须动态读取 NEAR RPC intents.near::current_salt（绝不硬编码已过期的 e110f317）

import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import {
  BSC_ASSETS,
  NEAR_MAINNET_RPC_URL,
  ONECLICK_API_BASE_URL,
} from "./constants.js";
import { bytesToBase64 } from "./receipt.js";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let num = 0n;
  for (const b of bytes) num = (num << 8n) | BigInt(b);
  let encoded = "";
  while (num > 0n) {
    const rem = Number(num % 58n);
    num = num / 58n;
    encoded = BASE58_ALPHABET[rem] + encoded;
  }
  return "1".repeat(zeros) + encoded;
}

// 只透传服务的简短错误说明，不反显任意请求体、签名或鉴权头。
function safeMessage(data: unknown) {
  if (!data || typeof data !== "object") return "";
  const field = data as {
    message?: unknown;
    error?: unknown;
    detail?: unknown;
  };
  const msg =
    field.message ??
    field.detail ??
    (typeof field.error === "object" && field.error
      ? Reflect.get(field.error, "message")
      : field.error);
  const text = Array.isArray(msg)
    ? msg.filter((x) => typeof x === "string").join(", ")
    : msg;
  if (
    typeof text !== "string" ||
    /authorization|bearer|token|credential|private.?key|api.?key|signature|ng[ts]_|eyJ|[\w-]{35,}/i.test(
      text,
    )
  )
    return "";
  return text.replace(/[\r\n\t]/g, " ").slice(0, 240);
}
async function checkedFetch(url: string, init: RequestInit, label: string) {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const message = safeMessage(await response.json().catch(() => null));
    throw new Error(
      label +
        " (HTTP " +
        response.status +
        ")" +
        (message ? " · " + message : ""),
    );
  }
  return response;
}

// 从 NEAR 主网 RPC 实时读取 intents.near::current_salt（4 字节 hex）
export async function fetchCurrentIntentsSalt(
  rpcUrl: string = NEAR_MAINNET_RPC_URL,
): Promise<Uint8Array> {
  const resp = await checkedFetch(
    rpcUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "sealpay-salt",
        method: "query",
        params: {
          request_type: "call_function",
          finality: "final",
          account_id: "intents.near",
          method_name: "current_salt",
          args_base64: "e30=", // {}
        },
      }),
    },
    "NEAR RPC failed",
  );
  const data = (await resp.json()) as {
    result?: { result?: number[] };
    error?: unknown;
  };
  if (!data.result?.result) {
    throw new Error(safeMessage(data) || "Unexpected NEAR RPC response");
  }
  const rawStr = new TextDecoder().decode(new Uint8Array(data.result.result));
  const saltHex = JSON.parse(rawStr) as string;
  const saltBytes = hexToBytes(saltHex);
  if (saltBytes.length !== 4) {
    throw new Error(`Invalid intents.near salt length: ${saltBytes.length}`);
  }
  return saltBytes;
}

// 按 @defuse-protocol/intents-sdk 规范组装 32 字节 VersionedNonce
export function buildVersionedNonce(
  salt4: Uint8Array,
  deadlineMs: number,
): string {
  const nowMs = Date.now();
  const buf = new Uint8Array(32);
  const view = new DataView(buf.buffer);
  // [0..4] magic = 56 28 f6 c6
  buf[0] = 0x56;
  buf[1] = 0x28;
  buf[2] = 0xf6;
  buf[3] = 0xc6;
  // [4] version = 0x00
  buf[4] = 0x00;
  // [5..9] current_salt (4 bytes)
  buf.set(salt4, 5);
  // [9..17] deadline_ns (uint64 LE)
  view.setBigUint64(9, BigInt(deadlineMs) * 1_000_000n, true);
  // [17..25] start_time_ns (int64 LE)
  view.setBigInt64(17, BigInt(nowMs) * 1_000_000n, true);
  // [25..32] random (7 bytes)
  crypto.getRandomValues(buf.subarray(25, 32));
  return bytesToBase64(buf);
}

// 构造任意 EVM/MetaMask 钱包用于换取 1Click User-Session 的精确 EIP-191 待签 JSON
export async function buildErc191AuthMessage(evmAddress: string): Promise<{
  payload: string;
  saltHex: string;
  deadline: string;
}> {
  const salt4 = await fetchCurrentIntentsSalt();
  const deadlineMs = Date.now() + 5 * 60 * 1000;
  const deadline = new Date(deadlineMs).toISOString();
  const nonce = buildVersionedNonce(salt4, deadlineMs);
  const signerId = evmAddress.toLowerCase();

  const payload = JSON.stringify({
    signer_id: signerId,
    verifying_contract: "intents.near",
    deadline,
    nonce,
    intents: [],
  });
  return { payload, saltHex: bytesToHex(salt4), deadline };
}

// 将 MetaMask personal_sign 返回的 65 字节 hex 签名归一化（v: 27/28 -> 0/1）并提交 1Click 认证
export async function authenticate1ClickWithErc191(
  payload: string,
  evmSignatureHex: `0x${string}`,
  baseUrl: string = ONECLICK_API_BASE_URL,
): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const sig = hexToBytes(evmSignatureHex.slice(2));
  if (sig.length !== 65)
    throw new Error(`Expected 65-byte EIP-191 signature, got ${sig.length}`);
  if (sig[64] === 27 || sig[64] === 28) sig[64] -= 27;
  if (sig[64] > 1) throw new Error("Invalid signature recovery ID");
  const signature = `secp256k1:${base58Encode(sig)}`;

  const resp = await checkedFetch(
    `${baseUrl.replace(/\/$/, "")}/v0/auth/authenticate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        signedData: { standard: "erc191", payload, signature },
      }),
    },
    "1Click auth failed",
  );
  return (await resp.json()) as {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
  };
}

export async function fetch1ClickConfidentialBalances(
  accessToken: string,
  baseUrl: string = ONECLICK_API_BASE_URL,
): Promise<{
  balances: Array<{ tokenId: string; available: string; source: "private" }>;
}> {
  const resp = await checkedFetch(
    `${baseUrl.replace(/\/$/, "")}/v0/account/balances`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    "1Click balances failed",
  );
  return (await resp.json()) as {
    balances: Array<{ tokenId: string; available: string; source: "private" }>;
  };
}

// 实时获取 BSC 资产 1Click 报价（dry: true，免 Key 可公网测试，有 Key 自动免附加费并支持 confidentiality）
export async function fetchLiveBscDryQuote(params: {
  originAsset?: string;
  destinationAsset?: string;
  amountAtomic: string;
  recipient: string;
  apiKey?: string;
  confidentiality?: "public" | "basic" | "advanced";
}): Promise<{
  amountInFormatted: string;
  amountOutFormatted: string;
  amountOutUsd: string;
  timeEstimate: number;
  signature?: string;
  depositType: string;
  recipientType: string;
}> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey) headers["X-API-Key"] = params.apiKey;

  const body: Record<string, unknown> = {
    dry: true,
    swapType: "EXACT_INPUT",
    slippageTolerance: 100,
    originAsset: params.originAsset ?? BSC_ASSETS.USDT.assetId,
    depositType: "ORIGIN_CHAIN",
    destinationAsset: params.destinationAsset ?? BSC_ASSETS.USDC.assetId,
    amount: params.amountAtomic,
    refundTo: params.recipient,
    refundType: "ORIGIN_CHAIN",
    recipient: params.recipient,
    recipientType: "DESTINATION_CHAIN",
    deadline: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
  };
  if (params.apiKey && params.confidentiality) {
    body.confidentiality = params.confidentiality;
  }

  const resp = await checkedFetch(
    `${ONECLICK_API_BASE_URL}/v0/quote`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
    "1Click quote failed",
  );
  const data = (await resp.json()) as {
    quote: {
      amountInFormatted: string;
      amountOutFormatted: string;
      amountOutUsd: string;
      timeEstimate: number;
    };
    signature?: string;
    quoteRequest: { depositType: string; recipientType: string };
  };
  return {
    amountInFormatted: data.quote.amountInFormatted,
    amountOutFormatted: data.quote.amountOutFormatted,
    amountOutUsd: data.quote.amountOutUsd,
    timeEstimate: data.quote.timeEstimate,
    signature: data.signature,
    depositType: data.quoteRequest.depositType,
    recipientType: data.quoteRequest.recipientType,
  };
}

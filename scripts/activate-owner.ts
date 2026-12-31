// 仅在回环接口提供一次性激活页。只读取 1Click 公开报价，服务端没有签名接口。
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  http,
  toHex,
  zeroAddress,
} from "viem";
import {
  BSC_ASSETS,
  NEAR_MAINNET_RPC_URL,
  ONECLICK_API_BASE_URL,
  bscGasPrice,
} from "@sealpay/core";

const order = JSON.parse(readFileSync("secrets/activation.json", "utf8"));
const { request, quote, ownerPublicKey } = order;
const token = BSC_ASSETS.USDT;
const from = getAddress(request.refundTo);
const deposit = getAddress(quote.depositAddress);
const amount = 50_000_000_000_000_000n;
const lock = "secrets/activation.requested";
const port = 4179;
const html = readFileSync("scripts/activate-owner.html", "utf8");
// 采用原请求和供应商有效期中更早的一个，额外留 5 分钟给钱包确认和链上收款。
const cutoff =
  Math.min(
    ...[request.deadline, quote.deadline, quote.timeWhenInactive].map(
      Date.parse,
    ),
  ) - 300_000;
assert(Number.isFinite(cutoff) && /^([a-f0-9]{64})$/.test(request.recipient));
assert(
  request.dry === false &&
    request.swapType === "EXACT_INPUT" &&
    request.depositMode === "SIMPLE",
);
assert(
  request.destinationAsset === "nep141:wrap.near" &&
    request.originAsset === token.assetId,
);
assert(
  request.depositType === "ORIGIN_CHAIN" &&
    request.refundType === "ORIGIN_CHAIN" &&
    request.recipientType === "DESTINATION_CHAIN",
);
assert(
  request.amount === amount.toString() && quote.amountIn === request.amount,
);
assert(deposit !== zeroAddress && from !== deposit && !quote.depositMemo);
assert(BigInt(quote.minAmountOut) >= 15_000_000_000_000_000_000_000n);

const rpc = createPublicClient({
  transport: http("https://bsc-rpc.publicnode.com", {
    timeout: 8000,
    retryCount: 0,
  }),
});
const data = encodeFunctionData({
  abi: erc20Abi,
  functionName: "transfer",
  args: [deposit, amount],
});
const brief = {
  from,
  deposit,
  owner: request.recipient,
  token: token.contractAddress,
  cutoff,
  expected: formatUnits(BigInt(quote.amountOut), 24),
  minimum: formatUnits(BigInt(quote.minAmountOut), 24),
};

// 验证服务端回显的完整订单、入金状态及专用公钥。网络异常时不得向钱包发出请求。
async function phase() {
  const [status, access] = await Promise.all([
    fetch(ONECLICK_API_BASE_URL + "/v0/status?depositAddress=" + deposit, {
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    }),
    fetch(NEAR_MAINNET_RPC_URL, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "query",
        params: {
          request_type: "view_access_key",
          account_id: request.recipient,
          public_key: ownerPublicKey,
          finality: "final",
        },
      }),
    }),
  ]);
  assert(status.ok && access.ok);
  const swap = await status.json(),
    key = await access.json();
  const live = swap.quoteResponse;
  for (const [k, v] of Object.entries(request))
    assert.equal(live.quoteRequest[k], v);
  assert.equal(getAddress(live.quote.depositAddress), deposit);
  assert(
    !live.quote.depositMemo &&
      live.quote.amountIn === request.amount &&
      live.quote.minAmountOut === quote.minAmountOut,
  );
  if (key.result?.permission === "FullAccess") return "active";
  assert.equal(key.error?.cause?.name, "UNKNOWN_ACCOUNT");
  if (["FAILED", "REFUNDED"].includes(swap.status)) return "stopped";
  if (
    existsSync(lock) ||
    swap.status !== "PENDING_DEPOSIT" ||
    BigInt(swap.swapDetails.depositedAmount ?? "0") !== 0n ||
    swap.swapDetails.originChainTxHashes?.length
  )
    return "pending";
  return Date.now() < cutoff ? "ready" : "expired";
}

// 所有交易参数在本地确定。浏览器不能指定别的收款人或金额。
async function transaction() {
  assert.equal(await phase(), "ready");
  const gasPrice = await bscGasPrice(rpc);
  const estimated = await rpc.estimateGas({
    account: from,
    to: token.contractAddress,
    data,
    gasPrice,
  });
  const gas = (estimated * 12n + 9n) / 10n;
  assert(gas > 0n && gas <= 110000n && Date.now() < cutoff);
  // 独占写入防止多页同时请求、刷新页面或重启后重复转账。
  writeFileSync(
    lock,
    JSON.stringify({ deposit, at: new Date().toISOString() }),
    { flag: "wx", mode: 0o600, flush: true },
  );
  return {
    from,
    to: token.contractAddress,
    data,
    gas: toHex(gas),
    gasPrice: toHex(gasPrice),
    value: "0x0",
    chainId: "0x38",
  };
}
const server = createServer(async (req, res) => {
  const host = req.headers.host;
  const nonce = randomBytes(18).toString("base64");
  res.setHeader("cache-control", "no-store");
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-" +
      nonce +
      "'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-content-type-options", "nosniff");
  try {
    assert(host === "127.0.0.1:" + port || host === "localhost:" + port);
    if (req.headers["sec-fetch-site"])
      assert(["none", "same-origin"].includes(req.headers["sec-fetch-site"]));
    if (req.method === "GET" && req.url === "/") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(html.replace("NONCE_HERE", nonce));
      return;
    }
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/state") {
      res.end(JSON.stringify({ ...brief, phase: await phase() }));
      return;
    }
    if (req.method === "POST" && req.url === "/transaction") {
      assert(
        req.headers.origin === "http://" + host &&
          req.headers["x-sealpay"] === "activate",
      );
      res.end(JSON.stringify(await transaction()));
      return;
    }
    res.writeHead(404).end();
  } catch {
    res.writeHead(409).end();
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    "本地确认页 http://127.0.0.1:" + port + "/ ，有效至",
    new Date(cutoff).toISOString(),
  ),
);
// 订单停止后仅保留一段时间供查看结果。
setTimeout(
  () => server.close(),
  Math.max(1000, cutoff - Date.now() + 900000),
).unref();

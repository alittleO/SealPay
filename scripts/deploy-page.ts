// 本机主网部署确认页。只构造预定义的两次部署，签署和广播留在 MetaMask 中。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { createServer } from "node:http";
import {
  createPublicClient,
  http,
  formatEther,
  formatGwei,
  getAddress,
  isHash,
  keccak256,
  type Hex,
} from "viem";
import { bscGasPrice, gasPriceCap } from "@sealpay/core";
import {
  artifact,
  deployFile,
  forgeFile,
  caps,
  names,
  prepareDeploy,
  verifyCreation,
  type Progress,
} from "./wallet-deploy.js";

process.umask(0o077);
const host = "127.0.0.1",
  port = 4179;
const from = getAddress(
  JSON.parse(readFileSync("secrets/activation.json", "utf8")).request.refundTo,
);
assert(!existsSync(forgeFile), "已经有 Foundry 部署记录");
const state: Progress = existsSync(deployFile)
  ? JSON.parse(readFileSync(deployFile, "utf8"))
  : { from, transactions: [] };
assert(state.from === from);
const rpc = createPublicClient({
  transport: http("https://bsc-rpc.publicnode.com", {
    timeout: 9000,
    retryCount: 1,
  }),
});
const save = () => {
  const tmp = deployFile + "." + process.pid;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", {
    mode: 0o600,
    flush: true,
  });
  renameSync(tmp, deployFile);
};
const html = readFileSync("scripts/deploy-page.html", "utf8");
const styles = readFileSync("scripts/activate-owner.html", "utf8")
  .split("<style>")[1]
  .split("</style>")[0];
const key = () => randomBytes(24).toString("hex");
const nextNonce = async () => {
  const [latest, pending] = await Promise.all(
    (["latest", "pending"] as const).map((blockTag) =>
      rpc.getTransactionCount({ address: from, blockTag }),
    ),
  );
  assert(latest === pending, "还有其他交易未完成");
  return latest;
};
async function stateView() {
  const i = state.transactions.length;
  const gasPrice = i < 2 ? await bscGasPrice(rpc) : 0n;
  return {
    from,
    transactions: state.transactions,
    waiting: !!state.pending,
    hash: state.pending?.hash,
    next: names[i],
    digest:
      i < 2
        ? artifact(i, state.transactions[0]?.contractAddress).digest
        : undefined,
    gwei: formatGwei(gasPrice),
    maxFees: caps.map((g) => formatEther(g * gasPriceCap)),
    estimates: [2097726n, 3353100n].map((g) => formatEther(g * gasPrice)),
  };
}
async function prepare(i: number) {
  assert(!existsSync(forgeFile) && !existsSync("secrets/run.lock"));
  const tx = await prepareDeploy(rpc, state, i);
  const nonce = await nextNonce();
  state.pending = { nonce, digest: keccak256(tx.data), token: key() };
  save();
  return { tx, token: state.pending.token };
}
async function finish(hash: Hex) {
  assert(
    state.pending &&
      isHash(hash) &&
      (state.pending.hash === undefined || state.pending.hash === hash),
  );
  assert.equal(await rpc.getChainId(), 56);
  const tx = await rpc.getTransaction({ hash });
  assert(
    tx.from.toLowerCase() === from.toLowerCase() &&
      tx.to === null &&
      keccak256(tx.input) === state.pending.digest,
  );
  state.pending.hash = hash;
  save();
  const receipt = await rpc.waitForTransactionReceipt({
    hash,
    confirmations: 3,
    timeout: 60000,
  });
  assert(receipt.contractAddress);
  const code = await rpc.getCode({ address: receipt.contractAddress });
  state.transactions.push(verifyCreation(state, tx, receipt, code));
  delete state.pending;
  save();
  console.log(
    "已核验部署",
    state.transactions.length,
    hash,
    "实际费用",
    formatEther(receipt.gasUsed * receipt.effectiveGasPrice),
    "BNB",
  );
  return { ok: true };
}
// 同一时间只处理一次状态变化。遇到不确定的发送结果时只允许复查原交易。
let busy = false;
async function change(
  path: string,
  headers: Record<string, string | string[] | undefined>,
) {
  assert(!busy);
  busy = true;
  try {
    if (path === "/prepare") return await prepare(Number(headers["x-step"]));
    if (path === "/confirm")
      return await finish(String(headers["x-hash"]) as Hex);
    if (path === "/rejected") {
      assert(
        state.pending &&
          !state.pending.hash &&
          state.pending.token === headers["x-ticket"],
      );
      assert.equal(state.pending.nonce, await nextNonce());
      delete state.pending;
      save();
      return { ok: true };
    }
    throw Error();
  } finally {
    busy = false;
  }
}
const server = createServer(async (req, res) => {
  const origin = req.headers.host;
  const nonce = key();
  res.setHeader("cache-control", "no-store");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; connect-src 'self'; script-src 'nonce-" +
      nonce +
      "'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  try {
    assert(origin === host + ":" + port || origin === "localhost:" + port);
    if (
      req.method === "GET" &&
      ["/", "/deploy", "/deploy/"].includes(req.url ?? "")
    ) {
      res.setHeader("content-type", "text/html;charset=utf-8");
      return void res.end(
        html.replace("STYLE_HERE", styles).replace("NONCE_HERE", nonce),
      );
    }
    res.setHeader("content-type", "application/json");
    if (req.headers["sec-fetch-site"])
      assert(req.headers["sec-fetch-site"] === "same-origin");
    if (req.method === "GET" && req.url === "/deployment")
      return void res.end(JSON.stringify(await stateView()));
    if (req.method === "POST" && req.url) {
      assert(
        req.headers.origin === "http://" + origin &&
          req.headers["x-sealpay"] === "deploy",
      );
      return void res.end(JSON.stringify(await change(req.url, req.headers)));
    }
    res.writeHead(404).end();
  } catch {
    res.writeHead(409).end();
  }
});
server.listen(port, host, () =>
  console.log("部署确认页 http://localhost:" + port + "/deploy"),
);

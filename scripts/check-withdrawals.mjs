// 只读复查公开桥事件，无需本机密钥。浏览器里的归档索引不构成 Witness 签名的一部分。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  erc20Abi,
  fallback,
  http,
  parseEventLogs,
} from "viem";
import { bsc } from "viem/chains";
import {
  BSC_ASSETS,
  BSC_READ_ENDPOINTS,
  NEAR_MAINNET_RPC_URL,
} from "@sealpay/core";

const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL("../apps/web/src/data/" + name + ".json", import.meta.url),
      "utf8",
    ),
  );
const evidence = read("mainnet-evidence");
const routes = read("near-withdrawals");
const payments = [evidence.invoice.payment, ...evidence.payroll];
const chain = createPublicClient({
  chain: bsc,
  transport: fallback(
    BSC_READ_ENDPOINTS.map((url) =>
      http(url, { timeout: 6500, retryCount: 0 }),
    ),
  ),
});
const bridge = "0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720";
const eventTopic =
  "0x149a9b4894cd196e577373565ed775a142868c352c10f7a522ff7791bdc2fc3c";
const asset = BSC_ASSETS.USDT;

async function finalOutcomes(hash) {
  for (const url of [
    NEAR_MAINNET_RPC_URL,
    "https://archival-rpc.mainnet.fastnear.com",
  ]) {
    let result;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "sealpay",
          method: "EXPERIMENTAL_tx_status",
          params: [hash, "intents.near"],
        }),
      });
      if (!response.ok) continue;
      result = (await response.json()).result;
    } catch {
      continue;
    }
    if (!result || result.final_execution_status !== "FINAL") continue;
    assert.equal(result.transaction.hash, hash);
    assert.equal(result.transaction.receiver_id, "intents.near");
    assert.ok("SuccessValue" in result.status);
    return result.receipts_outcome.map((r) => r.outcome);
  }
  throw new Error("无法取得 NEAR 最终交易记录，不能确认跨链对应关系。");
}

function matchingLogs(outcomes, executor, prefix) {
  return outcomes
    .filter((o) => o.executor_id === executor && !("Failure" in o.status))
    .flatMap((o) => o.logs)
    .filter((line) => line.startsWith(prefix));
}
async function verify(payment) {
  const t = JSON.parse(payment.receipt.terms);
  const route = routes.find((r) => r.bscTx === payment.tx);
  assert.ok(route && /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(route.nearTx));
  assert.equal(t.destination_tx_hash, route.bscTx);
  assert.equal(t.asset, asset.assetId);
  assert.equal(t.chain, "bsc");
  const [outcomes, receipt] = await Promise.all([
    finalOutcomes(route.nearTx),
    chain.getTransactionReceipt({ hash: route.bscTx }),
  ]);
  const recipient = "bnb:" + t.recipient.toLowerCase();
  const withdrawals = matchingLogs(outcomes, "intents.near", "EVENT_JSON:")
    .map((line) => JSON.parse(line.slice(11)))
    .filter((j) => j.event === "ft_withdraw")
    .flatMap((j) => j.data)
    .filter(
      (d) =>
        d.receiver_id === "omni.bridge.near" &&
        "nep141:" + d.token === t.asset &&
        d.amount === t.amount_out &&
        JSON.parse(d.msg).recipient === recipient,
    );
  assert.equal(withdrawals.length, 1);
  assert.ok(withdrawals[0].account_id);
  const events = matchingLogs(
    outcomes,
    "omni.bridge.near",
    '{"InitTransferEvent"',
  )
    .map((line) => JSON.parse(line).InitTransferEvent.transfer_message)
    .filter(
      (m) =>
        m.origin_nonce === route.originNonce &&
        m.recipient === recipient &&
        m.sender === "near:intents.near" &&
        m.token === "near:" + withdrawals[0].token &&
        m.amount === t.amount_out,
    );
  assert.equal(events.length, 1);
  // BSC 桥事件的第三个主题记录来源序号。再独立检查真实代币合约的到账事件。
  assert.equal(receipt.status, "success");
  assert.equal(receipt.transactionHash, route.bscTx);
  const bridgeLogs = receipt.logs.filter(
    (l) =>
      l.address.toLowerCase() === bridge &&
      l.topics[0] === eventTopic &&
      l.topics.length === 3 &&
      BigInt(l.topics[1]) === 1n &&
      BigInt(l.topics[2]) === BigInt(route.originNonce),
  );
  assert.equal(bridgeLogs.length, 1);
  const transfers = parseEventLogs({
    abi: erc20Abi,
    eventName: "Transfer",
    logs: receipt.logs,
  }).filter(
    (l) =>
      l.address.toLowerCase() === asset.contractAddress &&
      l.args.from.toLowerCase() === bridge &&
      l.args.to.toLowerCase() === t.recipient.toLowerCase() &&
      l.args.value === BigInt(t.amount_out),
  );
  assert.equal(transfers.length, 1);
  console.log(
    "NEAR → BSC",
    route.originNonce,
    "·",
    route.nearTx,
    "· 到账金额和收款人一致",
  );
  return withdrawals[0].account_id;
}
assert.equal(await chain.getChainId(), 56);
assert.equal(payments.length, 3);
assert.equal(routes.length, 3);
for (const k of ["nearTx", "bscTx", "originNonce"])
  assert.equal(new Set(routes.map((r) => r[k])).size, 3);
const accounts = await Promise.all(payments.map(verify));
assert.equal(new Set(accounts).size, 3);
console.log("三笔 NEAR 出金使用不同账户。检查范围仅限这三笔交易。");

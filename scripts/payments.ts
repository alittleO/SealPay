// 仅允许实盘白名单中的精确出金；本地保存幂等键，未知状态下禁止换键重试。
import {
  pollDestinationHash,
  transientTileError,
  checkWithdrawalOpen,
  submitWithdrawal,
  type Withdrawal,
} from "./recovery.js";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createPublicClient,
  fallback,
  http,
  isHash,
  parseEventLogs,
  erc20Abi,
  type Hex,
  type Address,
} from "viem";
import { bsc } from "viem/chains";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import {
  BSC_ASSETS,
  BSC_READ_ENDPOINTS,
  usdtToAtomic18,
  demoLimits,
  buildVerifiedReceiptBundle,
  fetchAndVerifyWitnessCheckpoint,
  type NearPaymentReceiptRaw,
} from "@sealpay/core";
import { checkGrant, checkQuote } from "./preflight.js";
import { requiredBalance, debitCaps } from "./budget.js";
import { parseReceiptTerms, type AgentApi } from "@sealpay/core/node";
import {
  asset,
  checkPolicy,
  ensure,
  save,
  type State,
  type Payment,
  Stop,
  waitForSuccess,
} from "./runtime.js";

export function publicBsc() {
  const urls = [process.env.BSC_RPC_URL, ...BSC_READ_ENDPOINTS].filter(Boolean);
  return createPublicClient({
    chain: bsc,
    transport: fallback(
      [...new Set(urls)].map((url) =>
        http(url, { timeout: 6500, retryCount: 0 }),
      ),
    ),
  });
}

export async function balance(api: AgentApi, s: State) {
  ensure(s.agent, "未建立 Agent。");
  const view = await api.getBalances(s.agent, {
    asset,
    source: "confidential",
  });
  ensure(view.source === "confidential", "账户类型错误。");
  s.available =
    view.balances.find((b) => b.asset_id === asset)?.available_raw ?? "0";
  save(s);
  return BigInt(s.available);
}

// 对目标链哈希另查真实 USDT 的 Transfer 事件。仅凭操作成功或 EVM 格式的哈希不予发布。
export async function confirmDelivery(
  hash: Hex,
  recipient: Address,
  amount: bigint,
  from?: Address,
) {
  const client = publicBsc();
  ensure((await client.getChainId()) === 56, "不是 BSC 主网。");
  const mined = await client.waitForTransactionReceipt({
    hash,
    confirmations: 3,
    timeout: 180_000,
  });
  const transfers = parseEventLogs({
    abi: erc20Abi,
    eventName: "Transfer",
    logs: mined.logs,
  });
  const total = transfers
    .filter(
      (e) =>
        e.address.toLowerCase() === BSC_ASSETS.USDT.contractAddress &&
        e.args.to.toLowerCase() === recipient.toLowerCase() &&
        (!from || e.args.from.toLowerCase() === from.toLowerCase()),
    )
    .reduce((v, e) => v + e.args.value, 0n);
  ensure(
    mined.transactionHash.toLowerCase() === hash.toLowerCase() &&
      mined.status === "success" &&
      total === amount,
    "USDT 转账事件不匹配。",
  );
}

export async function pay(
  api: AgentApi,
  s: State,
  name: string,
  recipient: Address,
  amount: string,
  max: string,
  reference: string,
) {
  if (s.payments[name]) return s.payments[name];
  checkWithdrawalOpen(s, name);
  const id = s.agent;
  ensure(
    id &&
      s.credential &&
      s.recipients.some((r) => r.toLowerCase() === recipient.toLowerCase()),
    "授权或白名单缺失。",
  );
  const request: Withdrawal = {
    asset,
    chain: "bsc",
    amount_out: amount,
    max_amount_in: max,
    confidential: true,
    recipient: recipient.toLowerCase(),
    reference,
  };
  if (!s.operations[name]) {
    await checkPolicy(api, s);
    if (!s.keys[name]) {
      await checkGrant(api, s);
      const index = ["invoice", "first", "second"].indexOf(name);
      const recovery = s.returns?.[name];
      const available = await balance(api, s);
      if (recovery) {
        ensure(
          recipient.toLowerCase() === s.recipients[0].toLowerCase() &&
            recovery.amount === amount &&
            recovery.max === max &&
            recovery.reference === reference &&
            BigInt(max) <= BigInt(usdtToAtomic18(demoLimits.perTransaction)) &&
            available >= BigInt(max),
          "余额取回参数不符。",
        );
      } else {
        ensure(
          index >= 0 &&
            BigInt(max) === debitCaps[index] &&
            available >= requiredBalance(index),
          "余额不足以覆盖剩余出金及安全线。",
        );
      }
      await checkQuote(api, s, request);
    }
    s.operations[name] = await submitWithdrawal(api, s, name, request);
    save(s);
  }
  const op = await waitForSuccess(api, s.operations[name]);
  ensure(
    op.type === "withdraw" &&
      op.agent_id === id &&
      op.correlation_id === s.operations[name],
    "操作类型不匹配。",
  );
  for (let i = 0; i < 60; i++) {
    const item = await api.getReceipt(id, op.correlation_id);
    ensure(
      item.type === "withdraw" && item.status !== "UNLOGGED",
      "未记录出金回执。",
    );
    if (item.status === "PROVEN" && item.receipt) {
      // 只选取收据的五个公共字段，绝不复制 details、策略、账户或授权。
      const { version, origin, leaf_index, opening, terms } = item.receipt;
      const receipt: NearPaymentReceiptRaw = {
        version,
        origin,
        leaf_index,
        opening,
        terms,
      };
      const parsed = parseReceiptTerms(terms);
      ensure(
        parsed.type === "withdraw" &&
          parsed.memo === undefined &&
          parsed.amount === undefined &&
          Object.entries(request).every(
            ([key, v]) => Reflect.get(parsed, key) === v,
          ),
        "收据与出金请求不符。",
      );
      const ckpt = await fetchAndVerifyWitnessCheckpoint();
      if (BigInt(leaf_index) < ckpt.treeSize) {
        let bundle;
        try {
          bundle = await buildVerifiedReceiptBundle(receipt, ckpt);
        } catch (e) {
          if (!transientTileError(e)) throw e;
          await sleep(4000);
          continue;
        }
        ensure(
          bundle.merkleVerified &&
            bundle.opening.resourceId === op.correlation_id,
          "收据关联或证明错误。",
        );
        const tx = await pollDestinationHash(api, op, parsed, 60 - i);
        await confirmDelivery(tx, recipient, BigInt(amount));
        const payment: Payment = {
          receipt,
          proof: bundle.solidityProof.inclusionProof,
          checkpoint: {
            payload: ckpt.rawPayload,
            signature: ckpt.rawSignatureBase64,
          },
          tx,
        };
        s.payments[name] = payment;
        save(s);
        await balance(api, s);
        return payment;
      }
    }
    await sleep(4000);
  }
  throw new Stop("尚无可验证回执，保留原操作编号。");
}

// 从持久化状态重新提取允许公开的字段，防止恢复记录中附带的其他信息进入前端。
function publicPayment(p: Payment): Payment {
  const { version, origin, leaf_index, opening, terms } = p.receipt;
  const { payload, signature } = p.checkpoint;
  ensure(
    isHash(p.tx) && p.proof.every((v) => isHash(v)),
    "收据交易或证明格式不匹配。",
  );
  return {
    receipt: { version, origin, leaf_index, opening, terms },
    proof: p.proof,
    checkpoint: { payload, signature },
    tx: p.tx,
  };
}

// 公开演示专用清单。公开入池与出金哈希会关联这些演示地址，不用于真实雇员数据。
export function publish(s: State) {
  ensure(
    s.contracts &&
      s.invoiceId &&
      s.hashes.create &&
      s.hashes.settle &&
      s.hashes.fund &&
      s.payments.invoice,
    "缺少完整的核销证据。",
  );
  const { vault, lightClient, vaultTx, lightClientTx } = s.contracts;
  const path = "apps/web/src/data/mainnet-evidence.json";
  const previous = JSON.parse(readFileSync(path, "utf8"));
  ensure(
    previous.chainId === 56 &&
      previous.contracts?.vault === vault &&
      previous.contracts?.lightClient === lightClient &&
      previous.contracts.vaultTx === vaultTx &&
      previous.contracts.lightClientTx === lightClientTx,
    "请先复核并归档这组主网部署。",
  );
  const setup = previous.activation;
  if (setup)
    ensure(
      isHash(setup.bscTx) &&
        /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(setup.nearTx) &&
        (setup.policyTx === undefined ||
          /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(setup.policyTx)),
      "激活记录格式无效。",
    );
  const data = {
    chainId: 56,
    activation: setup
      ? { bscTx: setup.bscTx, nearTx: setup.nearTx, policyTx: setup.policyTx }
      : undefined,
    contracts: { vault, lightClient, vaultTx, lightClientTx },
    funding: s.hashes.fund,
    invoice: {
      id: s.invoiceId,
      create: s.hashes.create,
      settle: s.hashes.settle,
      payment: publicPayment(s.payments.invoice),
    },
    payroll: [s.payments.first, s.payments.second]
      .filter(Boolean)
      .map(publicPayment),
  };
  const json = JSON.stringify(data, null, 2);
  ensure(
    !/ng[ts]_|eyJ[\w-]{15,}\.|private[_-]?key|grant[_-]?(?:id|token)|api[_-]?key/i.test(
      json,
    ),
    "发现非公开字段。",
  );
  writeFileSync(path + ".tmp", json + "\n", { mode: 0o644 });
  renameSync(path + ".tmp", path);
}

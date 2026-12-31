// 本地钱包签名页只接收原交易哈希，不能修改服务器选定的合约、收款人、金额或方法。
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  getAddress,
  isHash,
  keccak256,
  toHex,
  type Address,
  type Hex,
} from "viem";
import {
  BSC_ASSETS,
  BscGasError,
  CONFIDENTIAL_INVOICE_VAULT_ABI as abi,
  bscGasPrice,
  gasPriceCap,
} from "@sealpay/core";
import { asset, funding, invoiceAmount } from "./budget.js";
import { ensure, save, Stop, checked, type State } from "./runtime.js";
import { AgentApiError } from "@sealpay/core/node";
import type { publicBsc } from "./payments.js";
import { verifyMerchantEnvelope } from "./wallet-delegation.js";

// 只返回本地定义的原因码。第三方响应、节点错误和任意异常文本均不能直接返回给网页。
export function walletErrorCode(err: unknown, path?: string) {
  if (err instanceof Stop && err.code) return err.code;
  if (path === "/confirm") return "TX_MISMATCH";
  if (err instanceof BscGasError) return "GAS_PRICE_INVALID";
  if (err instanceof AgentApiError) {
    switch (err.code) {
      case "above_max_amount_in":
        return "QUOTE_OVER_CAP";
      case "high_fee":
        return "QUOTE_HIGH_FEE";
      case "route_unavailable":
      case "provider_unavailable":
        return "ROUTE_UNAVAILABLE";
      case "grant_revoked":
      case "grant_expired":
      case "invalid_grant":
        return "GRANT_INVALID";
      case "provider_rate_limited":
        return "PROVIDER_RATE_LIMITED";
      case "wallet_busy":
        return "WALLET_BUSY";
      default:
        return "AGENT_CHECK_FAILED";
    }
  }
  return "CHECK_FAILED";
}

export const limits = { fund: 110000n, create: 700000n, settle: 2000000n };
export type Step = keyof typeof limits;
type Client = ReturnType<typeof publicBsc>;
export type Call = { name: Step; from: Address; to: Address; data: Hex };
type Pending = NonNullable<State["walletRequest"]>;
export const digest = (call: Call) =>
  keccak256(toHex([call.name, call.from, call.to, call.data].join("|")));

// 对实际广播的调用逐字段校验，不能用另一笔成功的交易推进当前步骤。
function checkWalletMetadata(
  call: Call,
  pending: Pending,
  tx: {
    from: Address;
    to: Address | null;
    nonce: number;
    input: Hex;
    value: bigint;
    gas: bigint;
    gasPrice?: bigint | null;
    maxFeePerGas?: bigint | null;
    chainId?: number;
  },
) {
  const price = tx.gasPrice ?? tx.maxFeePerGas;
  ensure(
    pending.name === call.name &&
      pending.digest === digest(call) &&
      getAddress(tx.from) === call.from &&
      tx.to &&
      tx.value === 0n &&
      tx.nonce === pending.nonce &&
      (tx.chainId === undefined || tx.chainId === 56) &&
      tx.gas > 0n &&
      price &&
      price > 0n,
    "钱包实际交易与待签请求不一致，停止后续操作。",
  );
  // 签名前的硬顶仍在。已广播的同一调用必须保留，避免手续费变更导致重复付款。
  if (
    tx.gas > limits[call.name] ||
    price > gasPriceCap ||
    (tx.maxFeePerGas ?? 0n) > gasPriceCap
  )
    console.warn(
      "BSC_FEE_OVER_CAP · 已广播交易费率或用量超过预设值，请核对钱包。",
    );
}

export function checkWalletTransaction(
  call: Call,
  pending: Pending,
  tx: Parameters<typeof checkWalletMetadata>[2],
) {
  checkWalletMetadata(call, pending, tx);
  ensure(
    tx.to &&
      getAddress(tx.to) === getAddress(call.to) &&
      tx.input === call.data,
    "钱包实际交易与待签请求不一致，停止后续操作。",
  );
}

export async function verifyWalletTransaction(
  client: Client,
  call: Call,
  pending: Pending,
  tx: Awaited<ReturnType<Client["getTransaction"]>>,
) {
  if (call.name === "fund" || tx.to?.toLowerCase() === call.to.toLowerCase()) {
    checkWalletTransaction(call, pending, tx);
    return;
  }
  checkWalletMetadata(call, pending, tx);
  await verifyMerchantEnvelope(client, call, tx);
}

// 浏览器回传与命令行恢复共用同一校验。只接受原锁对应的哈希，不创建新交易。
export async function acceptWalletHash(
  client: Client,
  s: State,
  call: Call,
  hash: Hex,
  persist = save,
) {
  const pending = s.walletRequest;
  ensure(
    pending &&
      pending.name === call.name &&
      !s.hashes[call.name] &&
      isHash(hash) &&
      (await client.getChainId()) === 56,
    "缺少待确认的原始交易。",
  );
  const tx = await pollTransaction(client, hash);
  ensure(tx.hash === hash, "节点返回的交易哈希不符。");
  await verifyWalletTransaction(client, call, pending, tx);
  rememberWalletHash(s, pending, hash, persist);
}

// 明确取消与人工解锁都必须确认原序号未使用，不能靠查询不到哈希直接放行。
export async function canUnlock(
  client: Client,
  from: Address,
  pending: Pending,
) {
  if ((await client.getChainId()) !== 56) return false;
  const [latest, queued] = await Promise.all(
    (["latest", "pending"] as const).map((blockTag) =>
      client.getTransactionCount({ address: from, blockTag }),
    ),
  );
  return latest === pending.nonce && queued === pending.nonce;
}

// 节点对已广播交易的索引可能晚于钱包。总超时也包含单次 RPC 卡住的时间。
export async function pollTransaction(
  client: Client,
  hash: Hex,
  windowMs = 15000,
  interval = 700,
) {
  const deadline = Date.now() + windowMs;
  while (Date.now() < deadline) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const tx = await Promise.race([
        client.getTransaction({ hash }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("timeout")),
            Math.max(1, deadline - Date.now()),
          );
        }),
      ]);
      // 节点可能先返回待打包的交易，此时智能账户委托还未安装，不能判定为调用不匹配。
      if (tx && tx.blockNumber !== null) return tx;
    } catch {
      /* 节点错误不携带到页面，仅在时限内重查。 */
    } finally {
      clearTimeout(timer);
    }
    await new Promise((done) =>
      setTimeout(done, Math.max(0, Math.min(interval, deadline - Date.now()))),
    );
  }
  throw new Stop("TX_NOT_INDEXED", "TX_NOT_INDEXED");
}

// 付款人与商户分别承担对应步骤，合约部署者不代替商户签名。
export function stepSender(s: State, name: Step) {
  ensure(
    s.sender &&
      s.recipients[0] &&
      getAddress(s.sender) !== getAddress(s.recipients[0]),
    "付款方必须与商户分离。",
    "REQUEST_CHANGED",
  );
  return name === "fund" ? getAddress(s.sender) : getAddress(s.recipients[0]);
}

// 在付款方转出本金之前，要求独立商户余额足以承担两笔签名前的费用上限。
export async function checkMerchantGas(
  client: Pick<Client, "getBalance" | "getChainId">,
  s: State,
) {
  const issuer = stepSender(s, "create");
  ensure(
    (await checked(() => client.getChainId(), "RPC_UNAVAILABLE")) === 56,
    "商户网络不是 BSC 主网。",
    "WRONG_CHAIN",
  );
  const required = (limits.create + limits.settle) * gasPriceCap;
  ensure(
    (await checked(
      () => client.getBalance({ address: issuer }),
      "RPC_UNAVAILABLE",
    )) >= required,
    "商户需独立预留 " + formatEther(required) + " BNB 供开票与核销，禁止入金。",
    "MERCHANT_BNB_LOW",
  );
}

export function rememberWalletHash(
  s: State,
  request: Pending,
  hash: Hex,
  persist = save,
) {
  (s.walletHistory ??= {})[request.name] = request;
  s.hashes[request.name] = hash;
  delete s.walletRequest;
  persist(s);
}

// 已知原交易序号时，通过历史账户序号定位首次使用它的区块。查询失败不释放原锁。
export async function replacementByNonce(
  client: Client,
  from: Address,
  nonce: number,
) {
  const tip = await client.getBlockNumber({ cacheTime: 0 });
  if (
    (await client.getTransactionCount({ address: from, blockNumber: tip })) <=
    nonce
  )
    return;
  let low = 0n,
    high = tip;
  // 先在最近区块内查找，避免普通节点因历史状态被裁剪而拒绝查询。
  for (let span = 16n; span <= tip; span *= 2n) {
    const count = await client.getTransactionCount({
      address: from,
      blockNumber: tip - span,
    });
    if (count <= nonce) {
      low = tip - span + 1n;
      break;
    }
    high = tip - span;
  }
  while (low < high) {
    const mid = (low + high) / 2n;
    if (
      (await client.getTransactionCount({ address: from, blockNumber: mid })) >
      nonce
    )
      high = mid;
    else low = mid + 1n;
  }
  const block = await client.getBlock({
    blockNumber: low,
    includeTransactions: true,
  });
  return block.transactions.find(
    (t) => t.nonce === nonce && getAddress(t.from) === from,
  );
}

export async function reconcileWallet(
  client: Client,
  s: State,
  call: Call,
  persist = save,
  override?: Hex,
) {
  const { name, from } = call;
  const original = s.hashes[name];
  const pending = s.walletHistory?.[name];
  ensure(
    pending &&
      original &&
      pending.digest === digest(call) &&
      (await client.getChainId()) === 56,
    "缺少原交易或调用不一致。",
  );
  // 节点可直接找到原交易时无需扫描。手工提交的加速哈希也必须匹配同一个 nonce。
  const known = await client
    .getTransaction({ hash: override ?? original })
    .catch(() => undefined);
  const tx =
    known?.blockNumber != null
      ? known
      : await replacementByNonce(client, from, pending.nonce);
  if (tx) {
    await verifyWalletTransaction(client, call, pending, tx);
    if (tx.hash !== original) rememberWalletHash(s, pending, tx.hash, persist);
  }
  const mined = await client.waitForTransactionReceipt({
    hash: s.hashes[name],
    confirmations: 3,
    timeout: 180000,
  });
  const actual = await client.getTransaction({ hash: mined.transactionHash });
  ensure(
    actual.hash === mined.transactionHash &&
      actual.blockHash === mined.blockHash &&
      mined.to &&
      actual.to &&
      getAddress(mined.to) === getAddress(actual.to) &&
      getAddress(mined.from) === from,
    "交易与回执不匹配。",
  );
  await verifyWalletTransaction(client, call, pending, actual);
  if (actual.hash !== s.hashes[name])
    rememberWalletHash(s, pending, actual.hash, persist);
  return mined;
}

export function releaseRevert(
  s: State,
  name: Step,
  receipt: { transactionHash: Hex; status: string },
  approval: string | undefined,
  persist = save,
) {
  ensure(
    receipt.status === "reverted" &&
      receipt.transactionHash === s.hashes[name] &&
      approval === receipt.transactionHash &&
      !s.walletRequest &&
      !(name === "fund" && s.hashes.create) &&
      !(name === "create" && s.hashes.settle),
    "交易未成功。仅在已确认链上回滚时使用 --retry-reverted=交易哈希 解除当前步骤。",
  );
  (s.reverted ??= []).push(receipt.transactionHash);
  delete s.hashes[name];
  if (s.walletHistory) delete s.walletHistory[name];
  persist(s);
}

export async function prepareWalletCall(client: Client, s: State, call: Call) {
  const { from, to, data, name } = call;
  ensure(
    !s.walletRequest && !s.hashes[name] && stepSender(s, name) === from,
    "本笔交易已请求或账户不符。",
    "REQUEST_CHANGED",
  );
  if (name === "fund") {
    ensure(
      s.deposit &&
        Date.parse(s.deposit.expires) > Date.now() + 90000 &&
        to === BSC_ASSETS.USDT.contractAddress &&
        data ===
          encodeFunctionData({
            abi: erc20Abi,
            functionName: "transfer",
            args: [s.deposit.address, funding],
          }),
      "充值金额、收款地址或期限不符。",
      "ORDER_INVALID",
    );
  } else {
    ensure(
      to === s.contracts?.vault,
      "仅允许调用已验证的发票合约。",
      "REQUEST_CHANGED",
    );
    const decoded = decodeFunctionData({ abi, data });
    if (name === "create") {
      ensure(
        s.hashes.fund &&
          s.invoiceTermsHash &&
          data ===
            encodeFunctionData({
              abi,
              functionName: "createInvoice",
              args: [
                s.invoiceTermsHash,
                s.recipients[0].toLowerCase(),
                asset,
                invoiceAmount,
                "bsc",
                true,
                0n,
              ],
            }),
        "开票条款不符或未完成入金。",
        "REQUEST_CHANGED",
      );
    } else {
      ensure(
        s.hashes.create &&
          s.invoiceId &&
          s.payments.invoice &&
          decoded.functionName === "settleWithCheckpointAndReceipt" &&
          decoded.args[0] === BigInt(s.invoiceId),
        "核销方法、编号或付款凭证不符。",
        "REQUEST_CHANGED",
      );
    }
  }
  const gasPrice = await checked(() => bscGasPrice(client), "RPC_UNAVAILABLE");
  const [estimate, latest, pending] = await Promise.all([
    checked(
      () => client.estimateGas({ account: from, to, data, gasPrice }),
      "GAS_ESTIMATE_FAILED",
    ),
    checked(
      () => client.getTransactionCount({ address: from, blockTag: "latest" }),
      "RPC_UNAVAILABLE",
    ),
    checked(
      () => client.getTransactionCount({ address: from, blockTag: "pending" }),
      "RPC_UNAVAILABLE",
    ),
  ]);
  const gas = (estimate * 12n + 9n) / 10n;
  ensure(
    (s.unlockNonce === undefined || s.unlockNonce === latest) &&
      latest === pending,
    "序号变化或有未完成的交易。",
    "NONCE_BUSY",
  );
  ensure(
    estimate > 0n && gas <= limits[name],
    "预估费用无效或超限。",
    "GAS_LIMIT_EXCEEDED",
  );
  const request = {
    name,
    nonce: latest,
    digest: digest(call),
    gas: gas.toString(),
    price: gasPrice.toString(),
  };
  const tx = {
    from,
    to,
    data,
    chainId: "0x38",
    nonce: toHex(latest),
    value: "0x0",
    gas: toHex(gas),
    gasPrice: toHex(gasPrice),
  };
  return { request, tx };
}

export async function walletInvoice(
  client: Client,
  s: State,
  call: Call,
  beforeSign: () => Promise<void>,
) {
  const { name, from, to } = call;
  ensure(
    !s.walletRequest || s.walletRequest.digest === digest(call),
    "还有另一笔待确认交易，已停止。",
  );
  const html = readFileSync("scripts/wallet-invoice.html", "utf8");
  const styles = readFileSync("scripts/activate-owner.html", "utf8")
    .split("<style>")[1]
    .split("</style>")[0];
  const port = 4179,
    host = "127.0.0.1";
  const ticket = randomBytes(24).toString("hex");
  const info = {
    name,
    from,
    to,
    recipient: name === "fund" ? s.deposit!.address : s.recipients[0],
    amount: name === "fund" ? formatUnits(funding, 18) : "0",
    deadline: name === "fund" ? Date.parse(s.deposit!.expires) - 90000 : null,
    notice: name === "fund" ? s.notice : undefined,
    cap: formatEther(limits[name] * gasPriceCap),
    digest: digest(call),
  };
  // 每次只等待一笔明确授权的操作。即使刷新或重启，已发出的请求也只允许回查。
  return new Promise<void>((resolve, reject) => {
    let busy = false;
    const server = createServer(async (req, res) => {
      const origin = req.headers.host,
        nonce = randomBytes(18).toString("base64");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-" +
          nonce +
          "'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      if (origin !== host + ":" + port && origin !== "localhost:" + port)
        return void res.writeHead(403).end();
      if (req.method === "GET" && req.url === "/invoice") {
        res.setHeader("Content-Type", "text/html;charset=utf-8");
        return void res.end(
          html.replace("STYLE_HERE", styles).replace("NONCE_HERE", nonce),
        );
      }
      if (
        req.headers.origin !== "http://" + origin ||
        req.method !== "POST" ||
        req.headers["x-sealpay"] !== "invoice" ||
        busy
      )
        return void res.writeHead(409).end();
      res.setHeader("Content-Type", "application/json");
      busy = true;
      try {
        if (req.url === "/step")
          return void res.end(
            JSON.stringify({
              ...info,
              locked: !!s.walletRequest,
              unlockTicket: s.walletRequest ? ticket : undefined,
            }),
          );
        ensure(
          req.headers["x-call"] === info.digest,
          "请求已变更。",
          "REQUEST_CHANGED",
        );
        if (req.url === "/prepare") {
          ensure(
            !s.walletRequest && !s.hashes[name],
            "已发出请求。",
            "REQUEST_CHANGED",
          );
          await beforeSign();
          const { request, tx } = await prepareWalletCall(client, s, call);
          ensure(
            !info.deadline || Date.now() < info.deadline,
            "订单即将过期。",
            "ORDER_INVALID",
          );
          s.walletRequest = request;
          delete s.unlockNonce;
          save(s);
          return void res.end(JSON.stringify({ ticket, tx }));
        }
        const pending = s.walletRequest;
        ensure(pending, "没有原始请求。", "REQUEST_CHANGED");
        if (req.url === "/cancel" || req.url === "/unlock") {
          ensure(
            req.headers["x-ticket"] === ticket &&
              !s.hashes[name] &&
              (await canUnlock(client, from, pending)),
            "NONCE_UNSAFE",
            "NONCE_UNSAFE",
          );
          // 即使旧交易延迟出现，重签也只能使用同一序号。
          s.unlockNonce = pending.nonce;
          delete s.walletRequest;
          save(s);
          res.end('{"ok":true}');
          if (req.url === "/cancel") {
            server.close();
            reject(new Stop("已取消钱包签名，流程已停止。"));
          }
          return;
        }
        const hash = String(req.headers["x-hash"]);
        ensure(req.url === "/confirm" && isHash(hash), "交易无效。");
        await acceptWalletHash(client, s, call, hash);
        res.end('{"ok":true}');
        server.close();
        resolve();
      } catch (err) {
        const code = walletErrorCode(err, req.url);
        console.warn("钱包请求未核验", code);
        res.writeHead(409).end(JSON.stringify({ code }));
      } finally {
        busy = false;
      }
    });
    server.on("error", () =>
      reject(new Stop("签名页未启动，请检查本地端口 4179。")),
    );
    server.listen(port, host, () =>
      console.log("等待 MetaMask 确认", name, "http://localhost:4179/invoice"),
    );
  });
}

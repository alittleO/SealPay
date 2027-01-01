// 浏览器只读取公开配置。所有写入都通过用户选择的 MetaMask 账户逐笔确认。
import {
  erc20Abi,
  parseEventLogs,
  formatUnits,
  createPublicClient,
  createWalletClient,
  custom,
  http,
  fallback,
  getAddress,
  keccak256,
  isHash,
  isAddress,
  zeroAddress,
  toHex as toBytesHex,
  BaseError,
  ContractFunctionRevertedError,
  type Address,
  type Hex,
  type EIP1193Provider,
} from "viem";
import { bsc } from "viem/chains";
import {
  BSC_ASSETS,
  matchInvoiceTerms,
  BSC_READ_ENDPOINTS,
  CONFIDENTIAL_INVOICE_VAULT_ABI as abi,
  buildAdversarialCases,
} from "@sealpay/core";
import { bundleFor, inspectBundle, type Payment } from "./bundle";
export type { Payment } from "./bundle";
export { abi };
// 仅对公共读节点的连接失败、限流或服务故障短暂退避。合约回退由 viem 正常解码。
function readEndpoint(url: string) {
  let retryAt = 0;
  return http(url, {
    timeout: 4500,
    retryCount: 0,
    async fetchFn(input, init) {
      if (Date.now() < retryAt) throw new Error("RPC temporarily unavailable.");
      try {
        const response = await fetch(input, init);
        if (response.status === 429 || response.status >= 500)
          retryAt = Date.now() + 30_000;
        return response;
      } catch (error) {
        retryAt = Date.now() + 30_000;
        throw error;
      }
    },
  });
}
export const rpc = createPublicClient({
  chain: bsc,
  transport: fallback(BSC_READ_ENDPOINTS.map(readEndpoint), { retryCount: 0 }),
});
// 演示归档可缺省。单笔文件校验单独固定主网金库，不能从不可信的文件里指定 RPC 或合约。
export const proofVault = "0x8FFEe73Ec16B6CCf28e452c9F91A46e06997B7Da";
const archive = import.meta.glob("./data/mainnet-evidence.json", {
  eager: true,
  import: "default",
});
export const evidence = (archive["./data/mainnet-evidence.json"] ?? {
  chainId: 56,
  contracts: null,
  funding: null,
  invoice: null,
  payroll: [],
}) as {
  chainId: number;
  activation?: { bscTx: Hex; nearTx: string; policyTx?: string };
  contracts: null | {
    vault: Address;
    lightClient: Address;
    vaultTx: Hex;
    lightClientTx: Hex;
  };
  funding: Hex | null;
  invoice: null | { id: string; create: Hex; settle: Hex; payment: Payment };
  payroll: Payment[];
};
const configured =
  evidence.contracts?.vault || import.meta.env.VITE_INVOICE_VAULT_ADDRESS;
export const vault: Address | undefined =
  configured && isAddress(configured) && configured !== zeroAddress
    ? getAddress(configured)
    : undefined;
export const scanner = "https://bscscan.com";
export const short = (value: string) =>
  value.length > 19 ? value.slice(0, 9) + "…" + value.slice(-6) : value;
export const errorText = (err: unknown) =>
  err instanceof BaseError
    ? err.shortMessage
    : err instanceof Error
      ? err.message
      : "Request failed.";
export function provider() {
  return (window as Window & { ethereum?: EIP1193Provider }).ethereum;
}
// 钱包和 viem 都可能对 4902 做多层包装。用户拒绝切链时绝不触发加链。
function missingChain(error: unknown) {
  const seen = new Set<unknown>();
  while (error && typeof error === "object" && !seen.has(error)) {
    seen.add(error);
    const code = Reflect.get(error, "code");
    if (Number(code) === 4902) return true;
    if (Number(code) === 4001) return false;
    error = Reflect.get(error, "cause");
  }
  return false;
}
export async function wallet(expected?: Address) {
  const injected = provider();
  if (!injected)
    throw new Error("Open this page in a browser with MetaMask installed.");
  const client = createWalletClient({
    chain: bsc,
    transport: custom(injected),
  });
  const [account] = await client.requestAddresses();
  if (
    !account ||
    (expected && account.toLowerCase() !== expected.toLowerCase())
  )
    throw new Error("Reconnect the current account.");
  if ((await client.getChainId()) !== 56) {
    try {
      await client.switchChain({ id: 56 });
    } catch (error) {
      if (!missingChain(error)) throw error;
      await client.addChain({ chain: bsc });
      await client.switchChain({ id: 56 });
    }
  }
  if ((await client.getChainId()) !== 56)
    throw new Error("Switch to BNB Smart Chain (56).");
  if ((await client.getAddresses())[0]?.toLowerCase() !== account.toLowerCase())
    throw new Error("Account changed. Reconnect.");
  return { client, account };
}
export type Connect = () => Promise<Awaited<ReturnType<typeof wallet>>>;
export async function getBlock() {
  const [chain, block] = await Promise.all([
    rpc.getChainId(),
    rpc.getBlockNumber({ cacheTime: 0 }),
  ]);
  if (chain !== 56) throw new Error("Unexpected network");
  return block;
}

// 使用被核销时的检查点和保存的证明；只有匹配预期合约错误的拒绝才算通过。
export function historicalProof(p: Payment) {
  return inspectBundle(bundleFor(p)).solidityProof;
}

// 见证证明与目标链到账是两项独立检查。只统计指定 USDT 合约转给该收款人的事件。
export async function checkDelivery(p: Payment) {
  historicalProof(p);
  return deliveryEvents(p, await getBlock());
}

export async function confirmedReceipt(hash: Hex, block: bigint) {
  const r = await rpc.getTransactionReceipt({ hash });
  if (
    r.transactionHash.toLowerCase() !== hash.toLowerCase() ||
    r.status !== "success" ||
    block < r.blockNumber + 2n
  )
    throw new Error("BSC transaction is not confirmed.");
  return r;
}

async function deliveryEvents(p: Payment, block: bigint) {
  const terms = JSON.parse(p.receipt.terms);
  if (
    terms.asset !== BSC_ASSETS.USDT.assetId ||
    terms.chain !== "bsc" ||
    terms.confidential !== true ||
    !isAddress(terms.recipient) ||
    typeof terms.amount_out !== "string" ||
    !/^\d+$/.test(terms.amount_out) ||
    !isHash(p.tx) ||
    (terms.destination_tx_hash &&
      terms.destination_tx_hash.toLowerCase() !== p.tx.toLowerCase())
  )
    throw new Error("Invalid destination terms.");
  const r = await confirmedReceipt(p.tx, block);
  const transfers = parseEventLogs({
    abi: erc20Abi,
    eventName: "Transfer",
    logs: r.logs,
  }).filter(
    (l) =>
      l.address.toLowerCase() === BSC_ASSETS.USDT.contractAddress &&
      l.args.to.toLowerCase() === terms.recipient.toLowerCase(),
  );
  const total = transfers.reduce((n, l) => n + l.args.value, 0n);
  if (total <= 0n || total !== BigInt(terms.amount_out))
    throw new Error("Transfer event mismatch.");
  return {
    amount: formatUnits(total, 18),
    senders: [
      ...new Set(
        transfers.filter((t) => t.args.value > 0n).map((t) => t.args.from),
      ),
    ],
  };
}

export function readInvoice(id: string, address = vault) {
  if (!address || !/^[1-9]\d{0,77}$/.test(id) || BigInt(id) >= 2n ** 256n)
    throw new Error("Enter a valid invoice ID.");
  return rpc.readContract({
    address,
    abi,
    functionName: "getInvoice",
    args: [BigInt(id)],
  });
}

// 归档回执只负责提供核对材料。预期值取自合约，到账值取自代币事件，核销同时检查日志和状态。
async function inspectOrder(payment: Payment) {
  const inv = evidence.invoice;
  if (
    !inv ||
    !vault ||
    vault.toLowerCase() !== proofVault.toLowerCase() ||
    evidence.chainId !== 56
  )
    throw new Error("Missing BSC invoice.");
  const { solidityProof: proof, terms } = inspectBundle(bundleFor(payment));
  // 只有已知字段才可展示这张公开回执不含付款人地址的结论。
  const fields = new Set([
    "type",
    "asset",
    "chain",
    "amount_out",
    "max_amount_in",
    "recipient",
    "reference",
    "confidential",
    "destination_tx_hash",
    "intent_hash",
  ]);
  if (
    Object.keys(terms).some((key) => !fields.has(key)) ||
    terms.destination_tx_hash !== payment.tx
  )
    throw new Error("Unexpected public receipt fields.");
  const block = await getBlock();
  const [invoice, received] = await Promise.all([
    readInvoice(inv.id),
    deliveryEvents(payment, block),
  ]);
  return { invoice, received, inv, proof, terms, block, vault };
}

// 放货结论必须与真实核销事件、回执唯一标记和链上发票状态同时一致。
async function confirmOrder(order: Awaited<ReturnType<typeof inspectOrder>>) {
  const { invoice, received, inv, proof, terms, block, vault } = order;
  const id = BigInt(inv.id);
  const [created, settled, [leaf, audited, hash], used] = await Promise.all([
    confirmedReceipt(inv.create, block),
    confirmedReceipt(inv.settle, block),
    rpc.readContract({
      address: vault,
      abi,
      functionName: "auditReceiptForInvoice",
      args: [id, proof],
    }),
    rpc.readContract({
      address: vault,
      abi,
      functionName: "usedReceipts",
      args: [keccak256(toBytesHex(proof.correlationId))],
    }),
  ]);
  const { nullifier, alreadySettled } = matchInvoiceTerms(
    invoice,
    terms,
    proof.correlationId,
  );
  // MetaMask 的委托交易可经过中间合约，只信任指定金库实际发出的事件。
  const issued = parseEventLogs({
    abi,
    eventName: "InvoiceCreated",
    logs: created.logs,
  }).find(
    (e) =>
      e.address.toLowerCase() === vault.toLowerCase() &&
      e.args.invoiceId === id,
  )?.args;
  if (
    !issued ||
    issued.merchant !== invoice.merchant ||
    issued.termsHash !== invoice.termsHash ||
    issued.expectedReference !== invoice.expectedReference ||
    issued.expectedRecipient !== invoice.expectedRecipient ||
    issued.expectedAmount !== invoice.expectedAmount ||
    issued.expectedAsset !== invoice.expectedAsset ||
    issued.expectedChain !== invoice.expectedChain ||
    issued.exactOutput !== invoice.exactOutput
  )
    throw new Error("Invoice creation event mismatch.");
  const event = parseEventLogs({
    abi,
    eventName: "InvoiceSettled",
    logs: settled.logs,
  }).find(
    (e) =>
      e.address.toLowerCase() === vault.toLowerCase() &&
      e.args.invoiceId === id,
  )?.args;
  if (
    !event ||
    !alreadySettled ||
    !used ||
    event.merchant !== invoice.merchant ||
    audited !== nullifier ||
    event.correlationNullifier !== nullifier ||
    event.leafHash !== leaf ||
    event.settlementHash !== hash ||
    hash !== inv.payment.tx ||
    event.treeSize !== proof.treeSize ||
    event.leafIndex !== proof.leafIndex ||
    invoice.settledTreeSize !== proof.treeSize ||
    invoice.settledLeafIndex !== proof.leafIndex
  )
    throw new Error("Could not confirm settlement of this receipt.");
  return {
    expected: formatUnits(BigInt(invoice.expectedAmount), 18),
    received: received.amount,
    recipient: invoice.expectedRecipient,
    reference: invoice.expectedReference,
    block: settled.blockNumber,
  };
}

export async function verifyArchivedInvoice() {
  if (!evidence.invoice) throw new Error("Missing BSC invoice.");
  return confirmOrder(await inspectOrder(evidence.invoice.payment));
}

// 两张未修改的真回执都要验签、验证包含性和到账。不匹配时逐项报告，不计入合约回退。
export async function compareOrder(payment: Payment) {
  const order = await inspectOrder(payment);
  const { invoice, terms, proof, inv } = order;
  if (
    inv.id !== "1" ||
    !invoice.exactOutput ||
    !invoice.requireConfidential ||
    invoice.expectedChain !== terms.chain ||
    invoice.expectedAsset !== terms.asset ||
    typeof terms.reference !== "string" ||
    typeof terms.recipient !== "string" ||
    typeof terms.amount_out !== "string"
  )
    throw new Error("Unexpected invoice or payment terms.");
  const fields = [
    {
      label: "Recipient",
      expected: invoice.expectedRecipient,
      actual: terms.recipient,
    },
    {
      label: "Payment reference",
      expected: invoice.expectedReference,
      actual: terms.reference,
    },
    {
      label: "Exact amount",
      expected: invoice.expectedAmount,
      actual: terms.amount_out,
    },
  ];
  const matches = fields.every((field) => field.actual === field.expected);
  const settlement = matches ? await confirmOrder(order) : undefined;
  return { fields, leaf: proof.leafIndex, settlement };
}

export async function challenge(index: number) {
  const inv = evidence.invoice;
  if (!vault || !inv) throw new Error("Requires a settled mainnet invoice.");
  if ((await rpc.getChainId()) !== 56) throw new Error("Unexpected network.");
  const original = historicalProof(inv.payment);
  const test = buildAdversarialCases(original, inv.payment.receipt.terms)[
    index
  ];
  const id = BigInt(inv.id);
  await rpc.readContract({
    address: vault,
    abi,
    functionName: "auditReceiptForInvoice",
    args: [id, original],
  });
  const nullifier = keccak256(toBytesHex(original.correlationId));
  const used =
    index === 0
      ? await rpc.readContract({
          address: vault,
          abi,
          functionName: "usedReceipts",
          args: [nullifier],
        })
      : undefined;
  if (used === false) throw new Error("The receipt is not marked as used.");
  try {
    if (index === 0)
      await rpc.simulateContract({
        address: vault,
        abi,
        functionName: "settleWithReceipt",
        args: [id, test.proof],
      });
    else
      await rpc.readContract({
        address: vault,
        abi,
        functionName: "auditReceiptForInvoice",
        args: [id, test.proof],
      });
  } catch (err) {
    if (err instanceof BaseError) {
      const cause = err.walk((e) => e instanceof ContractFunctionRevertedError);
      if (
        cause instanceof ContractFunctionRevertedError &&
        cause.data &&
        test.expectedError.split(" / ").includes(cause.data.errorName)
      ) {
        const errorName = cause.data.errorName;
        if (errorName === "InvalidMerkleProof") {
          const [computedRoot, expectedRoot] = cause.data.args ?? [];
          if (
            typeof computedRoot !== "string" ||
            typeof expectedRoot !== "string" ||
            !isHash(computedRoot) ||
            !isHash(expectedRoot) ||
            computedRoot === expectedRoot
          )
            throw err;
          return { errorName, computedRoot, expectedRoot };
        }
        return {
          errorName,
          used,
          nullifier: index === 0 ? nullifier : undefined,
        };
      }
    }
    throw err;
  }
  throw new Error("Unexpected acceptance. Check this deployment.");
}

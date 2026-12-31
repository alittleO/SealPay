// 使用隔离的虚拟节点，测试期间不打开钱包、不读真实账户，也不写入实盘恢复点。
import test from "node:test";
import assert from "node:assert/strict";
import {
  encodeFunctionData,
  erc20Abi,
  keccak256,
  toHex,
  type Address,
} from "viem";
import {
  BSC_ASSETS,
  CONFIDENTIAL_INVOICE_VAULT_ABI as abi,
} from "@sealpay/core";
import { asset, funding, invoiceAmount } from "./budget.js";
import {
  prepareWalletCall,
  checkWalletTransaction,
  walletErrorCode,
} from "./wallet-invoice.js";
import type { State } from "./runtime.js";

const address = (n: number) => ("0x" + String(n).repeat(40)) as Address;
const from = address(1),
  deposit = address(2),
  merchant = address(3),
  vault = address(4);
const hash = keccak256(toHex("test"));
function state(): State {
  return {
    sender: from,
    recipients: [merchant],
    keys: {},
    operations: {},
    hashes: {},
    payments: {},
    deposit: {
      address: deposit,
      expires: new Date(Date.now() + 600000).toISOString(),
    },
    contracts: {
      vault,
      lightClient: address(5),
      vaultTx: hash,
      lightClientTx: hash,
    },
    invoiceTermsHash: hash,
  };
}
function mock(estimate = 50000n, price = 50000000n, nonces = [3, 3]) {
  return {
    getChainId: async () => 56,
    getGasPrice: async () => price,
    estimateGas: async () => estimate,
    getTransactionCount: async () => nonces.shift(),
  } as unknown as Parameters<typeof prepareWalletCall>[0];
}
const transfer = (target = deposit, amount = funding) =>
  encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [target, amount],
  });
const fund = {
  name: "fund" as const,
  from,
  to: BSC_ASSETS.USDT.contractAddress,
  data: transfer(),
};

test("入金只允许已确认的金额和专用地址，拒绝代币授权和过期单", async () => {
  const s = state();
  const { tx } = await prepareWalletCall(mock(), s, fund);
  assert.equal(tx.value, "0x0");
  assert.equal(tx.chainId, "0x38");
  assert.equal(BigInt(tx.gas), 60000n);
  for (const data of [
    transfer(address(8)),
    transfer(deposit, funding + 1n),
    encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [deposit, funding],
    }),
  ])
    await assert.rejects(
      prepareWalletCall(mock(), s, { ...fund, data }),
      /充值金额/,
    );
  s.deposit!.expires = new Date().toISOString();
  await assert.rejects(prepareWalletCall(mock(), s, fund), /期限/);
});
test("锁定后只接受原始交易，阻止重签、跨链、换账户、额外扣款和错序", async () => {
  const s = state();
  const { request, tx } = await prepareWalletCall(mock(), s, fund);
  s.walletRequest = request;
  await assert.rejects(prepareWalletCall(mock(), s, fund), /已请求/);
  const mined = {
    from,
    to: tx.to,
    input: tx.data,
    nonce: 3,
    gas: BigInt(tx.gas),
    gasPrice: BigInt(tx.gasPrice),
    value: 0n,
    chainId: 56,
  };
  checkWalletTransaction(fund, request, mined);
  for (const change of [
    { from: deposit },
    { to: deposit },
    { input: transfer(merchant) },
    { nonce: 4 },
    { value: 1n },
    { chainId: 1 },
  ]) {
    assert.throws(
      () => checkWalletTransaction(fund, request, { ...mined, ...change }),
      /不一致/,
    );
  }
  delete s.walletRequest;
  s.hashes.fund = hash;
  await assert.rejects(prepareWalletCall(mock(), s, fund), /已请求/);
});
test("签名前拒绝并行交易、估算超限和异常单价", async () => {
  for (const [client, reason] of [
    [mock(50000n, 50000000n, [1, 2]), "NONCE_BUSY"],
    [mock(99000n), "GAS_LIMIT_EXCEEDED"],
    [mock(0n), "GAS_LIMIT_EXCEEDED"],
    [mock(51000n, 100000001n), "GAS_PRICE_INVALID"],
    [
      Object.assign(mock(), {
        estimateGas: async () => {
          throw new Error("secret");
        },
      }),
      "GAS_ESTIMATE_FAILED",
    ],
    [
      Object.assign(mock(), {
        getGasPrice: async () => {
          throw new Error("secret");
        },
      }),
      "RPC_UNAVAILABLE",
    ],
  ] as const) {
    const s = state();
    await assert.rejects(
      prepareWalletCall(client, s, fund),
      (err) => walletErrorCode(err, "/prepare") === reason,
    );
    assert(!s.walletRequest);
  }
  assert.equal(
    walletErrorCode(new Error("secret"), "/prepare"),
    "CHECK_FAILED",
  );
  assert.equal(walletErrorCode(new Error("secret"), "/confirm"), "TX_MISMATCH");
});
test("开票须绑定已完成的入金、发票合约、指定商户和精确金额", async () => {
  const s = state();
  const data = encodeFunctionData({
    abi,
    functionName: "createInvoice",
    args: [hash, merchant, asset, invoiceAmount, "bsc", true, 0n],
  });
  const create = { name: "create" as const, from: merchant, to: vault, data };
  await assert.rejects(
    prepareWalletCall(mock(), s, { ...create, from }),
    /账户不符/,
  );
  await assert.rejects(
    prepareWalletCall(mock(), { ...s, sender: merchant }, create),
    /分离/,
  );
  await assert.rejects(prepareWalletCall(mock(), s, create), /未完成入金/);
  s.hashes.fund = hash;
  assert.equal(
    (await prepareWalletCall(mock(340174n), s, create)).tx.data,
    data,
  );
  await assert.rejects(
    prepareWalletCall(mock(), s, { ...create, to: merchant }),
    /发票合约/,
  );
  await assert.rejects(
    prepareWalletCall(mock(), s, { ...create, name: "settle" }),
    /核销/,
  );
  s.recipients[0] = deposit;
  await assert.rejects(
    prepareWalletCall(mock(), s, { ...create, from: deposit }),
    /条款/,
  );
});

test("已广播原调用超过费用硬顶只告警，签名前依然硬拦截", async () => {
  const { request, tx } = await prepareWalletCall(mock(), state(), fund);
  const mined = {
    from,
    to: tx.to,
    nonce: 3,
    input: tx.data,
    value: 0n,
    gas: 110000n,
    maxFeePerGas: 100000000n,
    chainId: 56,
  };
  checkWalletTransaction(fund, request, mined);
  checkWalletTransaction(fund, request, { ...mined, gasPrice: 60000000n });
  checkWalletTransaction(fund, request, {
    ...mined,
    gas: 110001n,
    maxFeePerGas: 100000001n,
  });
  for (const price of [0n, undefined])
    assert.throws(() =>
      checkWalletTransaction(fund, request, { ...mined, maxFeePerGas: price }),
    );
});
test("解锁要求两种序号均未变，且不能拿换过序号的请求重签", async () => {
  const { canUnlock } = await import("./wallet-invoice.js");
  const { request } = await prepareWalletCall(mock(), state(), fund);
  assert(await canUnlock(mock(), from, request));
  for (const pair of [
    [3, 4],
    [4, 4],
    [4, 3],
  ])
    assert(!(await canUnlock(mock(50000n, 50000000n, pair), from, request)));
  await assert.rejects(
    prepareWalletCall(mock(), { ...state(), unlockNonce: 2 }, fund),
  );
});
test("节点暂时未索引时查询原哈希，永久无响应时限时退出", async () => {
  const { pollTransaction } = await import("./wallet-invoice.js");
  let count = 0;
  const client = {
    getTransaction: async () => {
      if (++count === 1) throw Error("pending");
      return { hash, blockNumber: count === 2 ? null : 78n };
    },
  } as unknown as ReturnType<typeof mock>;
  assert.equal((await pollTransaction(client, hash, 1000, 1)).hash, hash);
  assert.equal(count, 3);
  // 未打包的委托在时限内持续返回时，只报告等待超时，避免误报调用不符。
  const pending = {
    getTransaction: async () => ({ hash, blockNumber: null }),
  } as unknown as ReturnType<typeof mock>;
  await assert.rejects(pollTransaction(pending, hash, 25, 1), /TX_NOT_INDEXED/);
  const hung = {
    getTransaction: () => new Promise(() => {}),
  } as unknown as ReturnType<typeof mock>;
  await assert.rejects(pollTransaction(hung, hash, 20, 1), /TX_NOT_INDEXED/);
});

test("原哈希消失后按序号定位加速交易，拒绝相同序号取消或换收款人", async () => {
  const { rememberWalletHash, reconcileWallet, releaseRevert } =
    await import("./wallet-invoice.js");
  const s = state();
  const { request, tx } = await prepareWalletCall(mock(), s, fund);
  const replacement = keccak256(toHex("speedup"));
  const actual = {
    from,
    to: tx.to,
    input: tx.data,
    nonce: 3,
    gas: 115000n,
    gasPrice: 120000000n,
    chainId: 56,
    value: 0n,
    hash: replacement,
    blockNumber: 75n,
    blockHash: hash,
  };
  const receipt = {
    transactionHash: replacement,
    from,
    to: tx.to,
    status: "success",
    blockHash: hash,
  };
  const client = {
    getChainId: async () => 56,
    getBlockNumber: async () => 100n,
    getTransaction: async ({ hash: h }: { hash: string }) =>
      h === replacement ? actual : undefined,
    getTransactionCount: async ({ blockNumber: b }: { blockNumber: bigint }) =>
      b < 75n ? 3 : 4,
    getBlock: async ({ blockNumber: b }: { blockNumber: bigint }) => ({
      transactions: b === 75n ? [actual] : [],
    }),
    waitForTransactionReceipt: async () => receipt,
  } as unknown as ReturnType<typeof mock>;
  const persist = () => {};
  rememberWalletHash(s, request, hash, persist);
  for (const input of ["0x" as const, transfer(address(9))]) {
    actual.input = input;
    await assert.rejects(reconcileWallet(client, s, fund, persist), /不一致/);
    assert.equal(s.hashes.fund, hash);
  }
  actual.input = tx.data;
  assert.equal(
    (await reconcileWallet(client, s, fund, persist)).transactionHash,
    replacement,
  );
  assert.equal(s.hashes.fund, replacement);
  assert.throws(() => releaseRevert(s, "fund", receipt, replacement, persist));
  receipt.status = "reverted";
  assert.throws(() => releaseRevert(s, "fund", receipt, hash, persist));
  releaseRevert(s, "fund", receipt, replacement, persist);
  assert.equal(s.hashes.fund, undefined);
  assert.deepEqual(s.reverted, [replacement]);
});

test("商户独立预留两次签名 Gas，不足时禁止启动转账", async () => {
  const { checkMerchantGas } = await import("./wallet-invoice.js");
  let balance = 269999999999999n;
  const client = {
    getChainId: async () => 56,
    getBalance: async ({ address }: { address: Address }) => {
      assert.equal(address, merchant);
      return balance;
    },
  };
  await assert.rejects(
    checkMerchantGas(client, state()),
    (err: Error) =>
      walletErrorCode(err) === "MERCHANT_BNB_LOW" &&
      /0.00027 BNB/.test(err.message),
  );
  balance++;
  await checkMerchantGas(client, state());
});

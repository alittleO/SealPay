// 浏览器签名和命令行共用的部署记录只含公开交易数据。此模块不读私钥。
import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import {
  getAddress,
  getContractAddress,
  encodeDeployData,
  isHash,
  keccak256,
  padHex,
  toHex,
  type Hex,
  type Address,
} from "viem";
import { bscGasPrice, gasPriceCap } from "@sealpay/core";

export const deployFile = "secrets/wallet-deploy.json";
export const forgeFile = "contracts/broadcast/Deploy.s.sol/56/run-latest.json";
export const names = [
  "NearLogLightClient",
  "ConfidentialInvoiceVault",
] as const;
export const caps = [2_540_000n, 4_060_000n] as const;
export type Deployment = {
  contractName: string;
  contractAddress: Address;
  hash: Hex;
};
export type Progress = {
  from: Address;
  transactions: Deployment[];
  pending?: { nonce: number; digest: Hex; token: string; hash?: Hex };
};

export function loadDeployments(): Deployment[] {
  assert(
    !(existsSync(forgeFile) && existsSync(deployFile)),
    "检测到两套部署记录，请先核实来源。",
  );
  const path = existsSync(deployFile) ? deployFile : forgeFile;
  if (!existsSync(path)) return [];
  const state = JSON.parse(readFileSync(path, "utf8"));
  assert(!state.pending && state.transactions.length === 2, "部署尚未完成");
  return state.transactions;
}

export function walletSender(): Address {
  assert(
    existsSync(deployFile) && loadDeployments().length === 2,
    "缺少钱包部署记录",
  );
  return getAddress(JSON.parse(readFileSync(deployFile, "utf8")).from);
}

// 第二个构造器只绑定第一笔实际部署的合约，不能从网页指定任意参数。
export function artifact(index: number, light?: Address) {
  const name = names[index];
  assert(name && (index === 0 || light));
  const a = JSON.parse(
    readFileSync("contracts/out/" + name + ".sol/" + name + ".json", "utf8"),
  );
  const data = encodeDeployData({
    abi: a.abi,
    bytecode: a.bytecode.object,
    args: index === 0 ? [] : [light],
  });
  let code: Hex = a.deployedBytecode.object;
  // 将唯一的不可变地址填回编译器给出的偏移，再逐字节比对链上代码。
  const refs = Object.values(a.deployedBytecode.immutableReferences ?? {}) as {
    length: number;
    start: number;
  }[][];
  assert.equal(refs.length, index);
  for (const ref of refs.flat()) {
    assert(light && ref.length === 32);
    const start = 2 + 2 * ref.start;
    code = (code.slice(0, start) +
      padHex(light, { size: 32 }).slice(2).toLowerCase() +
      code.slice(start + 64)) as Hex;
  }
  return { name, data, digest: keccak256(data), code };
}
type GasRPC = {
  getChainId(): Promise<number>;
  getGasPrice(): Promise<bigint>;
  estimateGas(p: {
    account: Address;
    data: Hex;
    gasPrice: bigint;
  }): Promise<bigint>;
};
export async function prepareDeploy(
  client: GasRPC,
  s: Progress,
  index: number,
) {
  assert(!s.pending && index === s.transactions.length && index < 2);
  const { data } = artifact(index, s.transactions[0]?.contractAddress);
  const gasPrice = await bscGasPrice(client);
  const estimate = await client.estimateGas({
    account: s.from,
    data,
    gasPrice,
  });
  const gas = (estimate * 12n + 9n) / 10n;
  assert(estimate > 0n && gas <= caps[index]);
  // 无 to 字段代表创建合约。构造器不收 BNB，也不调用任何代币。
  return {
    from: s.from,
    chainId: "0x38",
    value: "0x0",
    data,
    gas: toHex(gas),
    gasPrice: toHex(gasPrice),
  };
}
export function verifyCreation(
  s: Progress,
  tx: {
    hash: Hex;
    from: Address;
    to: Address | null;
    nonce: number;
    input: Hex;
    value: bigint;
  },
  receipt: {
    transactionHash: Hex;
    status: string;
    contractAddress?: Address | null;
    gasUsed: bigint;
    effectiveGasPrice: bigint;
  },
  code: Hex | undefined,
): Deployment {
  const i = s.transactions.length;
  assert(
    s.pending &&
      isHash(tx.hash) &&
      s.pending.hash === tx.hash &&
      receipt.transactionHash === tx.hash,
  );
  assert(
    getAddress(tx.from) === s.from &&
      tx.nonce === s.pending.nonce &&
      tx.to === null &&
      tx.value === 0n,
  );
  const a = artifact(i, s.transactions[0]?.contractAddress);
  assert(
    a.digest === s.pending.digest &&
      a.data === tx.input &&
      receipt.status === "success",
  );
  const expected = getContractAddress({
    from: s.from,
    nonce: BigInt(tx.nonce),
  });
  assert(
    receipt.contractAddress && getAddress(receipt.contractAddress) === expected,
  );
  assert(code && code.toLowerCase() === a.code.toLowerCase());
  assert(
    receipt.effectiveGasPrice <= gasPriceCap && receipt.gasUsed <= caps[i],
  );
  return { contractName: a.name, contractAddress: expected, hash: tx.hash };
}

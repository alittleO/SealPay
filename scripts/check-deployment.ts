// 独立复核两笔主网部署，只读取公开链上数据。没有两份精确匹配记录时不更新前端。
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { formatEther, getAddress, isHash } from "viem";
import { publicBsc } from "./payments.js";
import { artifact, loadDeployments, names } from "./wallet-deploy.js";
import { ensure, Stop } from "./runtime.js";

async function check() {
  const records = loadDeployments();
  ensure(records.length === 2, "尚未取得两笔部署记录。");
  const client = publicBsc();
  ensure((await client.getChainId()) === 56, "网络不符。");
  let total = 0n;
  let sender;
  for (const [i, item] of records.entries()) {
    const address = getAddress(item.contractAddress);
    const hash = item.hash;
    ensure(item.contractName === names[i] && isHash(hash), "部署记录不匹配。");
    const [tx, receipt, code] = await Promise.all([
      client.getTransaction({ hash }),
      client.getTransactionReceipt({ hash }),
      client.getCode({ address }),
    ]);
    const built = artifact(i, records[0].contractAddress);
    sender ??= getAddress(tx.from);
    ensure(
      getAddress(tx.from) === sender &&
        tx.to === null &&
        tx.value === 0n &&
        tx.input === built.data &&
        receipt.status === "success" &&
        receipt.transactionHash === hash &&
        receipt.contractAddress &&
        getAddress(receipt.contractAddress) === address &&
        code?.toLowerCase() === built.code.toLowerCase(),
      "创建交易、合约地址或运行代码不一致。",
    );
    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    total += fee;
    console.log(names[i], address, hash, formatEther(fee), "BNB");
    const response = await fetch(
      "https://sourcify.dev/server/v2/contract/56/" + address,
      {
        signal: AbortSignal.timeout(15000),
      },
    );
    ensure(response.ok, "没有取得 Sourcify 记录，请先验证源码。");
    const matched = await response.json();
    ensure(
      String(matched.chainId) === "56" &&
        getAddress(matched.address) === address &&
        matched.creationMatch === "exact_match" &&
        matched.runtimeMatch === "exact_match",
      "Sourcify 尚未同时确认创建代码和运行代码精确匹配。",
    );
  }
  console.log("两份源码均精确匹配，部署费用合计", formatEther(total), "BNB");
  const [light, vault] = records;
  const contracts = {
    vault: getAddress(vault.contractAddress),
    lightClient: getAddress(light.contractAddress),
    vaultTx: vault.hash,
    lightClientTx: light.hash,
  };
  const path = "apps/web/src/data/mainnet-evidence.json";
  const data = JSON.parse(readFileSync(path, "utf8"));
  ensure(data.chainId === 56, "前端网络不符。");
  if (data.contracts) {
    ensure(
      Object.entries(contracts).every(([k, v]) => data.contracts[k] === v),
      "已有其他合约记录，拒绝覆盖。",
    );
    return;
  }
  // 只导出主网地址和交易哈希，避免把部署过程中的临时凭证写入静态站。
  ensure(
    data.funding === null && data.invoice === null && data.payroll.length === 0,
    "已有支付记录，拒绝覆盖。",
  );
  const tmp = path + "." + process.pid + ".tmp";
  writeFileSync(
    tmp,
    JSON.stringify(
      { chainId: 56, contracts, funding: null, invoice: null, payroll: [] },
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
  renameSync(tmp, path);
}

try {
  await check();
} catch (err) {
  console.error(
    err instanceof Stop
      ? err.message
      : "部署尚未完成或复核失败，前端证据未改动。",
  );
  process.exitCode = 1;
}

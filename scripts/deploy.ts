// 保留现有 Foundry 部署脚本。预览时不读私钥，也不启动 Forge。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPublicClient, formatGwei, http } from "viem";
import { bsc } from "viem/chains";
import { BSC_MAINNET_RPC_URL, bscGasPrice } from "@sealpay/core";
import { ensure, required, run } from "./runtime.js";
import { deployFile, forgeFile } from "./wallet-deploy.js";

await run("deploy", async (s) => {
  ensure(
    !s.contracts && !existsSync(forgeFile) && !existsSync(deployFile),
    "已有部署记录，请先核对交易状态，避免重复部署。",
  );
  const key = required("BSC_DEPLOYER_PRIVATE_KEY");
  ensure(/^0x[\da-f]{64}$/i.test(key), "专用私钥格式错误。");
  const url = process.env.BSC_RPC_URL?.trim() || BSC_MAINNET_RPC_URL;
  // 取价与部署使用同一个节点。Foundry 通过配置别名读取节点地址，密钥不进入命令行。
  const client = createPublicClient({
    chain: bsc,
    transport: http(url, { retryCount: 0 }),
  });
  const gasPrice = await bscGasPrice(client);
  console.log("本次部署 Gas 单价", formatGwei(gasPrice), "Gwei");
  const localForge = join(homedir(), ".foundry/bin/forge");
  const result = spawnSync(
    existsSync(localForge) ? localForge : "forge",
    [
      "script",
      "script/Deploy.s.sol:DeploySealPay",
      "--rpc-url",
      "bsc",
      "--legacy",
      "--with-gas-price",
      gasPrice.toString(),
      "--slow",
      "--broadcast",
    ],
    {
      cwd: "contracts",
      env: {
        HOME: homedir(),
        PATH: process.env.PATH,
        BSC_RPC_URL: url,
        BSC_DEPLOYER_PRIVATE_KEY: key,
      },
      // 失败详情可能包含节点令牌，禁止自动转发。
      stdio: "ignore",
    },
  );
  ensure(
    !result.error && result.status === 0,
    "部署未确认，请核查 Foundry 广播记录和链上状态，勿直接重试。",
  );
  console.log(
    "部署完成，请核查 contracts/broadcast/Deploy.s.sol/56/run-latest.json。",
  );
});

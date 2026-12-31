// 仅查询，不生成新订单或签名。
import { checkMerchantGas } from "./wallet-invoice.js";
import { walletSender } from "./wallet-deploy.js";
import { publicBsc } from "./payments.js";
import { preflight } from "./preflight.js";
import { run } from "./runtime.js";
await run("preflight", async (s, api) => {
  await preflight(api, s);
  console.log("三笔路线已核对，未签名、未转账。");
  await checkMerchantGas(publicBsc(), { ...s, sender: walletSender() });
  console.log("商户独立 Gas 预留已满足。");
});

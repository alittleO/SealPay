// 人工释放一笔明确拒绝的操作，仅更新本地恢复点，不触发付款。
import { run } from "./runtime.js";
import { releaseRefusal } from "./recovery.js";
await run("retry", async (s, api) => {
  const name =
    process.argv.find((a) => a.startsWith("--step="))?.slice(7) ?? "";
  await releaseRefusal(
    api,
    s,
    name,
    process.argv.includes("--confirm-unspent"),
  );
  console.log(
    "已归档原拒绝，未发起付款。下一次运行需要重新检查授权、余额和报价。",
  );
});

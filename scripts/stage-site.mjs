// 单独整理可发布的静态文件。交付目录不包含根目录、授权文件、构建缓存和源码映射。
import { createHash } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  lstatSync,
  existsSync,
} from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
const dist = "apps/web/dist";
const files = new Map();
for (const name of readdirSync(dist, { recursive: true })) {
  const src = join(dist, name);
  const info = lstatSync(src);
  if (info.isDirectory()) continue;
  assert(
    info.isFile() &&
      /^(?:index\.html|seal\.svg|assets\/[\w.-]+\.(?:js|css|woff2))$/.test(
        name,
      ),
    "存在未列入发布清单的文件",
  );
  files.set(name, readFileSync(src));
}
const evidence = readFileSync("apps/web/src/data/mainnet-evidence.json");
const records = JSON.parse(evidence);
assert.equal(records.chainId, 56);
assert(files.has("index.html"));
const js = [...files]
  .filter(([name]) => name.endsWith(".js"))
  .map(([, v]) => v.toString())
  .join("");
for (const expected of [
  ...Object.values(records.contracts ?? {}),
  ...Object.values(records.activation ?? {}),
  records.funding,
  records.invoice?.create,
  records.invoice?.payment.tx,
  records.invoice?.settle,
  ...records.payroll.map((p) => p.tx),
].filter(Boolean))
  assert(js.includes(expected), "构建产物与公开证据不一致，请重新构建");
files.set("mainnet-evidence.json", evidence);
// 跨链索引与原始签名回执分开发布，避免误把浏览器链接当成签名字段。
const routes = readFileSync("apps/web/src/data/near-withdrawals.json");
for (const route of JSON.parse(routes)) {
  assert(
    /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(route.nearTx) &&
      js.includes(route.nearTx) &&
      js.includes(route.bscTx),
    "跨链索引与构建产物不一致",
  );
}
files.set("near-withdrawals.json", routes);
const cf = "functions/log/[[path]].js";
const sources = new Map([
  [cf, readFileSync("apps/web/" + cf)],
  ["vercel.json", readFileSync("apps/web/vercel.json")],
]);
const all = [...files, ...sources];
const hash = createHash("sha256");
for (const [name, value] of all) {
  hash.update(name).update(value);
  assert(
    !/(?:ngt_|ngs_)[a-zA-Z0-9_-]{18,}|eyJ[\w-]{15,}\.[\w-]+\.|-----BEGIN [\w ]*PRIVATE KEY|NEAR_AGENT_API_KEY|NEAR_ONECLICK_JWT|BSC_DEPLOYER_PRIVATE_KEY|ownerSecret|signed_delegate|grant_token/i.test(
      value.toString(),
    ),
    "发现疑似非公开内容，终止打包",
  );
}
const folder = hash.digest("hex").slice(0, 16);
const root = ".checks/publish/" + folder;
// 按内容摘要建立新目录，不覆盖已关联到云服务的工程。重复运行时逐字节核实文件。
for (const [name, value] of [...files, ...sources]) {
  const targets =
    name === cf
      ? ["cloudflare/" + name]
      : name === "vercel.json"
        ? ["vercel/" + name]
        : ["cloudflare/dist/" + name, "vercel/" + name];
  for (const target of targets) {
    const path = join(root, target);
    mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    if (existsSync(path))
      assert(readFileSync(path).equals(value), "已有文件内容不符");
    else writeFileSync(path, value, { flag: "wx" });
  }
}
writeFileSync(".checks/publish/current", folder + "\n");
console.log(
  "静态发布包已生成",
  root,
  "主网发票",
  records.invoice?.id ?? "尚未核销",
  "发薪回执数",
  records.payroll.length,
);

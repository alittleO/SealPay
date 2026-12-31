// 使用官方本地 Pages 运行时验收构建目录，既检查响应也检查浏览器显示的页面。
import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const cwd =
  ".checks/publish/" +
  readFileSync(".checks/publish/current", "utf8").trim() +
  "/cloudflare";
const base = "http://127.0.0.1:4193";
const server = spawn(
  process.env.WRANGLER_BIN || "pnpm",
  [
    ...(process.env.WRANGLER_BIN ? [] : ["dlx", "wrangler@4"]),
    "pages",
    "dev",
    "dist",
    "--ip",
    "127.0.0.1",
    "--port",
    "4193",
    "--compatibility-date",
    "2026-01-01",
  ],
  {
    cwd,
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  },
);
let browser;
try {
  for (let n = 0; n < 90; n++) {
    assert(server.exitCode === null, "Pages 未启动");
    if (
      await fetch(base)
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(1000);
  }
  browser = await chromium.launch({
    executablePath:
      process.env.CHROME_PATH ||
      (existsSync("/usr/bin/google-chrome")
        ? "/usr/bin/google-chrome"
        : undefined),
    args: ["--no-proxy-server"],
  });
  const page = await browser.newPage();
  for (const [path, title] of Object.entries({
    verify: "Audit console",
    invoices: "Invoice studio",
    payroll: "Batch payroll",
    oneclick: "1Click",
  })) {
    for (const suffix of ["", "/"]) {
      const url = base + "/" + path + suffix;
      const r = await page.goto(url, { waitUntil: "domcontentloaded" });
      assert.equal(r.status(), 200);
      assert.equal(new URL(page.url()).pathname.replace(/\/$/, ""), "/" + path);
      await page.waitForFunction(
        (t) => document.title === t + " · SealPay",
        title,
        { timeout: 6000 },
      );
    }
  }
  // 静态证据须与源码逐字节一致，禁止误回退到首页。
  for (const file of ["near-withdrawals.json", "mainnet-evidence.json"]) {
    const response = await fetch(base + "/" + file);
    assert.equal(response.status, 200);
    assert.equal(
      await response.text(),
      readFileSync("apps/web/src/data/" + file, "utf8"),
    );
  }
  const tile = "/tile/0/000";
  const [proxied, origin] = await Promise.all(
    [base + "/log", "https://log.agentsonintents.com"].map((prefix) =>
      fetch(prefix + tile, {
        redirect: "manual",
        signal: AbortSignal.timeout(18000),
      }),
    ),
  );
  assert.equal(proxied.status, 200);
  assert.equal(origin.status, 200);
  const data = Buffer.from(await proxied.arrayBuffer());
  assert.equal(data.length, 8192);
  assert.deepEqual(data, Buffer.from(await origin.arrayBuffer()));
  assert.equal((await fetch(base + "/log/tile/not-a-tile")).status, 404);
  console.log("Pages 四个入口、尾斜杠、真实瓦片与非法路径均通过。");
} finally {
  await browser?.close();
  if (server.pid && server.exitCode === null)
    process.kill(-server.pid, "SIGTERM");
}

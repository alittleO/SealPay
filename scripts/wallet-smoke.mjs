// 完全隔离的浏览器替身验证 409 后只查原哈希，绝不接触真实签名页或钱包。
import { chromium } from "playwright-core";
import { readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ||
    (existsSync("/usr/bin/google-chrome")
      ? "/usr/bin/google-chrome"
      : undefined),
});
try {
  const page = await browser.newPage();
  const html = readFileSync("scripts/wallet-invoice.html", "utf8").replace(
    "STYLE_HERE",
    readFileSync("scripts/activate-owner.html", "utf8")
      .split("<style>")[1]
      .split("</style>")[0],
  );
  const from = "0x" + "1".repeat(40),
    to = "0x55d398326f99059ff775485246999027b3197955",
    recipient = "0x" + "2".repeat(40),
    hash = "0x" + "3".repeat(64);
  // 签名前拒绝不应锁单，不应展示任何上游文本，也不应出现提交哈希的误导。
  const rejected = [
    ["MERCHANT_BNB_LOW", "0.00027 BNB"],
    ["GAS_PRICE_INVALID", "0.1 Gwei"],
    ["GRANT_LIFETIME", "48 小时"],
    ["QUOTE_OVER_CAP", "扣款上限"],
    ["QUOTE_HIGH_FEE", "高费告警"],
    ["secret-upstream", "REQUEST_FAILED"],
  ];
  let refusal;
  let prepared = 0,
    confirmed = 0;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/invoice")
      return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/step")
      return route.fulfill({
        json: {
          name: "fund",
          from,
          to,
          recipient,
          amount: "8",
          cap: "0.000011",
          deadline: Date.now() + 60000,
          digest: "fake",
          locked: prepared > 0,
        },
      });
    if (path === "/prepare") {
      if (refusal)
        return route.fulfill({
          status: 409,
          json: { code: refusal, detail: "secret-upstream" },
        });
      prepared++;
      return route.fulfill({
        json: {
          ticket: "demo",
          tx: {
            from,
            to,
            chainId: "0x38",
            gasPrice: "0x2faf080",
            gas: "0xea60",
            value: "0x0",
            data:
              "0xa9059cbb" +
              recipient.slice(2).padStart(64, "0") +
              (8n * 10n ** 18n).toString(16).padStart(64, "0"),
          },
        },
      });
    }
    if (path === "/confirm") {
      assert.equal(req.headers()["x-hash"], hash);
      if (!confirmed++)
        return route.fulfill({ status: 409, json: { code: "TX_NOT_INDEXED" } });
      return route.fulfill({ json: { ok: true } });
    }
    return route.abort();
  });
  await page.addInitScript(
    ({ from, hash }) => {
      window.sent = 0;
      window.ethereum = {
        isMetaMask: true,
        request: async ({ method }) => {
          if (method === "eth_chainId") return "0x38";
          if (method === "eth_sendTransaction") {
            window.sent++;
            return hash;
          }
          return [from];
        },
      };
    },
    { from, hash },
  );
  await page.goto("http://sealpay.invalid/invoice");
  for (const [code, reason] of rejected) {
    refusal = code;
    await page.locator("#risk").check();
    await page.locator("#go").click();
    await page
      .locator("#msg")
      .filter({ hasText: reason })
      .waitFor({ timeout: 4000 });
    assert.doesNotMatch(
      await page.locator("#msg").innerText(),
      /secret-upstream|原交易哈希/,
    );
    assert(await page.locator("#original").isHidden());
    assert(await page.locator("#go").isDisabled());
    assert.equal(await page.evaluate(() => window.sent), 0);
  }
  refusal = undefined;
  await page.locator("#risk").check();
  await page.locator("#go").click();
  await page.getByText(/TX_NOT_INDEXED/).waitFor({ timeout: 4000 });
  assert.equal(await page.locator("#original").inputValue(), hash);
  assert(await page.locator("#unlock").isHidden());
  await page.getByRole("button", { name: "提交原哈希" }).click();
  await page.getByText("已提交 · 请勿重发").waitFor({ timeout: 4000 });
  assert.equal(await page.evaluate(() => window.sent), 1);
  assert.equal(prepared, 1);
  assert.equal(confirmed, 2);
  console.log(
    "签名前 6 种拒绝均未签名，签名后 409 恢复只发起一次模拟钱包请求。",
  );
} finally {
  await browser.close();
}

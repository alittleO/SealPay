// 生产包浏览器验收。使用隔离浏览器，除公共查询与干报价外，所有签名和认证接口均在本地模拟。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";
const root = fileURLToPath(new URL(".", import.meta.url));
const server = await preview({
  root,
  preview: { host: "127.0.0.1", port: 4186 },
});
let browser;
try {
  const executablePath =
    process.env.CHROME_PATH ||
    (existsSync("/usr/bin/google-chrome")
      ? "/usr/bin/google-chrome"
      : undefined);
  browser = await chromium.launch({
    executablePath,
    args: ["--no-proxy-server"],
  });
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text().slice(0, 100));
  });
  const url = server.resolvedUrls.local[0];
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const nav = (name) => page.getByRole("link", { name, exact: true }).click();
  mkdirSync(".checks", { recursive: true });
  async function capture(name) {
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
        name + " 页面横向溢出",
      );
      if (width !== 320)
        await page.screenshot({
          path: ".checks/" + name + width + ".png",
          fullPage: true,
        });
    }
    await page.setViewportSize({ width: 1366, height: 900 });
  }
  await page.goto(url + "verify/#order-check");
  await page.getByText("Nomination: Confidential Payments").waitFor();
  await page.getByText("Mainnet beta", { exact: true }).waitFor();
  await btn("Run checks").waitFor({ timeout: 40000 });
  assert.equal(await page.locator(".proofrow .good").count(), 3);
  const anchor = await page.locator("#order-check").boundingBox();
  if (anchor) assert(Math.abs(anchor.y) < 80, "挑战入口未定位到交互区");
  await capture("audit");
  await btn("View report").click();
  assert.equal(await page.locator("dialog .check .positive").count(), 7);
  await page.keyboard.press("Escape");
  await btn("Contracts").click();
  await page.getByText("ConfidentialInvoiceVault", { exact: true }).waitFor();
  // 从已核验的公开清单逐一核对构建产物中的地址、交易和源码入口。
  const { contracts, invoice, payroll, funding, activation } = JSON.parse(
    readFileSync(root + "src/data/mainnet-evidence.json", "utf8"),
  );
  if (contracts) {
    for (const name of ["lightClient", "vault"]) {
      const hrefs = [
        "https://bscscan.com/address/" + contracts[name],
        "https://bscscan.com/tx/" + contracts[name + "Tx"],
        "https://repo.sourcify.dev/56/" + contracts[name],
      ];
      for (const href of hrefs) {
        assert.equal(
          await page.locator('.contract a[href="' + href + '"]').count(),
          1,
        );
      }
    }
  }
  if (activation?.policyTx) {
    assert.equal(
      await page
        .locator(
          '.contract a[href="https://nearblocks.io/txns/' +
            activation.policyTx +
            '"]',
        )
        .count(),
      1,
    );
  }
  await btn("Payments").click();
  for (const hash of [
    funding,
    invoice?.create,
    invoice?.settle,
    invoice?.payment.tx,
    ...payroll.map((p) => p.tx),
  ].filter(Boolean)) {
    assert.equal(
      await page
        .locator('.tx a[href="https://bscscan.com/tx/' + hash + '"]')
        .count(),
      1,
    );
  }
  await page.getByText("Invoice settlement", { exact: true }).waitFor();
  // 只有已结算真票据才运行链上拒绝测试，网络错误和未核销都不能算成功。
  const challenges = [
    "Replay receipt",
    "Tamper amount",
    "Replace recipient",
    "Disable privacy",
  ];
  const bundles = [];
  if (invoice) {
    // 三个状态由真实回执驱动。对照付款交易哈希核查链接顺序和跨链序号。
    const status = page.locator(".tx .bsc-status");
    await page
      .locator(".tx .bsc-status.good")
      .nth(2)
      .waitFor({ timeout: 30000 });
    assert.deepEqual(await status.allTextContents(), [
      "Confirmed",
      "Confirmed",
      "Confirmed",
    ]);
    if (payroll.length === 2) {
      const routes = JSON.parse(
        readFileSync(root + "src/data/near-withdrawals.json", "utf8"),
      );
      const links = page.locator(".near-links a");
      assert.equal(await links.count(), 3);
      for (const [i, record] of [invoice.payment, ...payroll].entries()) {
        const route = routes.find((r) => r.bscTx === record.tx);
        assert.equal(
          await links.nth(i).getAttribute("href"),
          "https://nearblocks.io/txns/" + route.nearTx,
        );
        assert.equal(
          await links.nth(i).locator("code").textContent(),
          String(route.originNonce),
        );
      }
    }
    // 先用真实节点确认主流程。独立模拟核销回执暂缺，再恢复真实节点重新查验。
    const panel = page.locator(".merchant-demo");
    const passed = panel.locator(".receipt-state.passed");
    const runInvoice = async (name) => {
      await btn(name).click();
      await panel
        .locator(".receipt-state.passed,.merchant-error")
        .waitFor({ timeout: 45000 });
      assert.equal(await passed.count(), 1, await panel.innerText());
      const terms = JSON.parse(invoice.payment.receipt.terms);
      assert.equal(
        await panel.locator("h1").innerText(),
        "Invoice #" + invoice.id + " verified",
      );
      assert.deepEqual(
        await panel.locator(".receipt-amounts strong").allInnerTexts(),
        ["2.00", "2.00"],
      );
      assert.equal(
        await panel.locator("dd code").first().getAttribute("title"),
        terms.recipient,
      );
      assert.equal(
        await panel.locator("dd code").last().innerText(),
        terms.reference,
      );
      assert.equal(await panel.locator("dd svg[aria-label]").count(), 2);
      assert.match(await panel.innerText(), /Omitted from receipt/);
      for (const hash of [invoice.payment.tx, invoice.settle])
        assert.equal(
          await panel
            .locator('a[href="https://bscscan.com/tx/' + hash + '"]')
            .count(),
          1,
        );
      console.log(
        "主网发票",
        invoice.id,
        await panel.locator(".merchant-intro small").innerText(),
      );
    };
    assert.equal(await passed.count(), 0);
    await runInvoice("Verify invoice #" + invoice.id);
    await capture("verified");
    await btn("View receipt").click();
    assert.deepEqual(
      JSON.parse(await page.locator("dialog pre").innerText()),
      invoice.payment,
    );
    await page.keyboard.press("Escape");
    if (payroll.length === 2) {
      // 两张原始回执使用各自的签名检查点。两次点击均须发起真实的金库查询。
      const order = page.locator("#order-check");
      const expected = JSON.parse(invoice.payment.receipt.terms);
      for (const [i, payment] of [invoice.payment, payroll[0]].entries()) {
        const terms = JSON.parse(payment.receipt.terms);
        const calls = [];
        const record = (req) => {
          if (req.method() !== "POST") return;
          const data = req.postDataJSON();
          if (
            data?.method === "eth_call" &&
            data.params[0].to?.toLowerCase() === contracts.vault.toLowerCase()
          )
            calls.push(data.params[0].data);
        };
        page.on("request", record);
        await btn(
          i ? "Check Receipt B (2.13 USDT)" : "Check Receipt A (2.00 USDT)",
        ).click();
        await order
          .locator(".order-result, [role=alert]")
          .waitFor({ timeout: 45000 });
        page.off("request", record);
        const text = await order.innerText();
        assert.match(
          text,
          i ? /Do not release order/ : /Safe to release order/,
        );
        assert(text.includes("Leaf #" + payment.receipt.leaf_index));
        assert.equal(
          await order
            .locator(".order-proof span")
            .filter({ hasText: "PASS" })
            .count(),
          3,
        );
        assert.equal(
          await order
            .locator("tbody tr." + (i ? "mismatch" : "matched"))
            .count(),
          3,
        );
        assert.deepEqual(await order.locator("tbody th").allTextContents(), [
          "Recipient",
          "Payment reference",
          "Exact amount",
        ]);
        for (const [row, field] of [
          "recipient",
          "reference",
          "amount_out",
        ].entries()) {
          const cells = order.locator("tbody tr").nth(row).locator("code");
          assert.equal(
            await cells.first().getAttribute("title"),
            expected[field],
          );
          assert.equal(await cells.last().getAttribute("title"), terms[field]);
        }
        assert(
          calls.some(
            (data) =>
              data.endsWith(invoice.id.padStart(64, "0")) && data.length === 74,
          ),
        );
        assert.equal(await page.locator(".attacks .positive").count(), 0);
        await capture(i ? "order-b" : "order-a");
      }
      const roles = page.locator(".visibility");
      await btn("Who sees what?").click();
      for (const role of ["Payer", "Merchant", "Public Observer", "Provider"]) {
        await btn(role).click();
        assert.match(
          await roles.locator(".role-scope").innerText(),
          new RegExp("Visible to " + role),
        );
      }
      await capture("visibility");
      await btn("Direct USDT Transfer vs SealPay").click();
      assert.equal(await roles.locator("tbody tr").count(), 3);
      console.log(
        "两张主网回执均通过验签和到账检查，A 已核销，B 三项不符。四种视角切换通过。",
      );
    }
    let missing = 0;
    const hideSettlement = async (route) => {
      const request = route.request();
      const q = request.method() === "POST" && request.postDataJSON();
      if (
        q?.method === "eth_getTransactionReceipt" &&
        [invoice.settle, funding].includes(q.params[0])
      ) {
        missing++;
        return route.fulfill({
          json: { jsonrpc: "2.0", id: q.id, result: null },
        });
      }
      return route.continue();
    };
    await page.route("**/*", hideSettlement);
    await btn("Contracts").click();
    await btn("Payments").click();
    await status
      .nth(1)
      .filter({ hasText: "Unverified" })
      .waitFor({ timeout: 25000 });
    assert.equal(await status.nth(1).getAttribute("class"), "badge bsc-status");
    await btn("Verify again").click();
    await panel.getByRole("alert").waitFor({ timeout: 45000 });
    assert(missing > 0);
    assert.equal(await passed.count(), 0);
    assert.equal(await panel.locator("dd svg[aria-label]").count(), 0);
    assert.equal(await panel.locator("a").count(), 0);
    await page.unroute("**/*", hideSettlement);
    await btn("Contracts").click();
    await btn("Payments").click();
    await page
      .locator(".tx .bsc-status.good")
      .nth(2)
      .waitFor({ timeout: 30000 });
    console.log("入池回执缺失时未显示确认，恢复后三笔交易均已由主网确认。");
    await runInvoice("Retry verification");
    for (const [index, name] of challenges.entries()) {
      await btn(name).click();
      // 读取本项的最终结果。节点报错时直接显示原因，不能等到超时或把其他项目当成通过。
      const result = page
        .locator(".attacks > div > p")
        .filter({ hasText: name });
      await result
        .filter({ hasNotText: "Checking…" })
        .waitFor({ timeout: 45000 });
      const message = await result.innerText();
      assert.equal(await result.getAttribute("class"), "positive", message);
      assert.match(
        message,
        /Rejected · (InvoiceAlreadySettled|ReceiptAlreadyUsed|InvalidMerkleProof|ConfidentialityRequired)$/,
      );
      if (index === 0)
        await page
          .getByText("vault.usedReceipts(nullifier) === true", { exact: false })
          .waitFor();
      if (message.endsWith("InvalidMerkleProof")) {
        const text = await result.locator("..").locator("pre").innerText();
        const roots = text.match(/0x[0-9a-f]{64}/gi);
        assert(roots?.length === 2 && roots[0] !== roots[1]);
      }
      console.log(name, message);
    }
    await page.screenshot({
      path: ".checks/mainnet-reverts.png",
      fullPage: true,
    });
  } else {
    for (const name of challenges) assert(await btn(name).isDisabled());
    console.log("无已核销的主网发票，四项合约拒绝测试尚未执行。");
  }
  if (process.argv.includes("--require-mainnet"))
    assert(
      contracts && funding && invoice && payroll.length === 2,
      "缺少真实入池、发票或发薪证据，不能通过实盘验收。",
    );
  const proofButtons = page.getByRole("button", { name: "Proof", exact: true });
  if (invoice) {
    const records = [invoice.payment, ...payroll];
    assert.equal(await proofButtons.count(), records.length);
    assert.equal(
      new Set(records.map((p) => p.receipt.leaf_index)).size,
      records.length,
    );
    for (let i = 0; i < records.length; i++) {
      await proofButtons.nth(i).click();
      await page
        .getByText("Verified against the archived Witness checkpoint.")
        .waitFor();
      await page
        .getByText("USDT delivery verified on BSC.", { exact: false })
        .waitFor();
      assert.deepEqual(
        JSON.parse(await page.locator("dialog pre").innerText()),
        records[i],
      );
      const download = page.waitForEvent("download");
      await page
        .getByRole("link", { name: "Download proof bundle (.json)" })
        .click();
      const file = await download;
      const json = readFileSync(await file.path(), "utf8");
      const routes = JSON.parse(
        readFileSync(root + "src/data/near-withdrawals.json", "utf8"),
      );
      const p = records[i];
      assert.deepEqual(JSON.parse(json), {
        ...(i === 0 ? { invoiceId: invoice.id } : {}),
        receipt: p.receipt,
        checkpoint: p.checkpoint,
        inclusionProof: p.proof,
        bscTx: p.tx,
        nearTx: routes.find((r) => r.bscTx === p.tx).nearTx,
      });
      bundles.push(json);
      const sender = page.locator("dialog .delivery-sender a").first();
      assert.match(
        await sender.getAttribute("href"),
        /^https:\/\/bscscan\.com\/address\/0x[0-9a-f]{40}$/i,
      );
      console.log(
        "BSC 到账与见证证明",
        records[i].receipt.leaf_index,
        await sender.getAttribute("href"),
      );
      await page.keyboard.press("Escape");
    }
  }
  await btn("Connect wallet").click();
  await page.getByRole("alert").waitFor();
  await nav("Invoice studio");
  await capture("invoice");
  assert(await btn("Create invoice").isDisabled());
  assert.equal(await page.getByRole("checkbox").count(), 2);
  await page.getByRole("checkbox").first().check();
  if (contracts) assert(await btn("Create invoice").isEnabled());
  await page
    .getByPlaceholder("Purchase order or document digest")
    .fill("consent reset");
  assert(await btn("Create invoice").isDisabled());
  await page.locator("textarea").fill("{}");
  await page.getByLabel("Invoice ID", { exact: true }).fill("1");
  assert(await btn("Settle on BSC").isDisabled());
  await page.getByRole("checkbox").last().check();
  if (contracts) assert(await btn("Settle on BSC").isEnabled());
  await page.getByRole("checkbox").last().uncheck();
  await btn("Verify proof").click();
  await page.getByRole("alert").waitFor();
  if (invoice) {
    const id = page.getByPlaceholder("On-chain number");
    await id.fill("");
    await page.locator("textarea").fill("");
    await btn("Load invoice #" + invoice.id).click();
    assert.equal(await id.inputValue(), invoice.id);
    assert.deepEqual(
      JSON.parse(await page.locator("textarea").inputValue()),
      invoice.payment.receipt,
    );
    assert(await btn("Settle on BSC").isDisabled());
    await btn("Verify proof").click();
    const match = page.getByText(
      "Invoice #" +
        invoice.id +
        " terms matched · Already settled with this receipt",
    );
    await match.or(page.getByRole("alert")).waitFor({ timeout: 45000 });
    assert.equal(
      await match.count(),
      1,
      await page
        .locator("main")
        .innerText()
        .then((s) => s.slice(-350)),
    );
    await page.getByRole("checkbox").last().check();
    assert(await btn("Settle on BSC").isDisabled());
    await id.fill("9999999999999999999999");
    assert.equal(await match.count(), 0);
    await btn("Verify proof").click();
    await page.getByRole("alert").waitFor({ timeout: 45000 });
    assert.equal(await match.count(), 0);
    await id.fill("");
    await btn("Verify proof").click();
    await page.getByText(/Inclusion verified/).waitFor({ timeout: 45000 });
    assert.equal(await match.count(), 0);
  }
  if (bundles.length === 3) {
    await page.getByPlaceholder("Purchase order or document digest").fill("");
    // 真正切断浏览器网络。验证过程不能向日志接口、公开证据或其他地址请求材料。
    const requests = [];
    const record = (r) => requests.push(r.url());
    const area = page.locator("textarea");
    const form = page.locator(".form").last();
    const verify = btn("Verify proof");
    await page.context().setOffline(true);
    page.on("request", record);
    try {
      for (const [index, json] of bundles.entries()) {
        if (index === 0) {
          const choose = page.waitForEvent("filechooser");
          await btn("Import proof bundle (.json)").click();
          await (
            await choose
          ).setFiles({
            name: "merchant.json",
            mimeType: "application/json",
            buffer: Buffer.from(json),
          });
          await form.locator(".bundle-note").waitFor();
        } else await area.fill(json);
        assert.equal(await area.inputValue(), json);
        assert.equal(await btn("Settle on BSC").count(), 0);
        await verify.click();
        await form
          .getByText(/Offline proof verified/)
          .waitFor({ timeout: 4500 });
        const bundle = JSON.parse(json);
        const text = await form.innerText();
        assert(text.includes("Leaf #" + bundle.receipt.leaf_index));
        assert(text.includes(bundle.inclusionProof.length + " siblings"));
        assert(!text.includes("terms matched"));
        assert(
          text.includes(
            index === 0 ? "Offline. Invoice terms" : "No invoice ID",
          ),
        );
      }
      for (const mutate of [
        (b) =>
          (b.checkpoint.signature =
            (b.checkpoint.signature[0] === "A" ? "B" : "A") +
            b.checkpoint.signature.slice(1)),
        (b) => (b.inclusionProof[0] = "0x" + "00".repeat(32)),
        (b) => (b.receipt.terms += " "),
        (b) => (b.bscTx = payroll[0].tx),
        (b) => delete b.checkpoint,
      ]) {
        const bad = JSON.parse(bundles[0]);
        mutate(bad);
        await area.fill(JSON.stringify(bad));
        await verify.click();
        await form.getByRole("alert").waitFor({ timeout: 4000 });
        assert.equal(await form.locator(".positive").count(), 0);
      }
      assert.deepEqual(requests, []);
    } finally {
      page.off("request", record);
      await page.context().setOffline(false);
    }
    await area.fill(bundles[0]);
    await verify.click();
    await form
      .getByText(/Live BSC · Invoice #1 terms matched · Already settled/)
      .waitFor({ timeout: 30000 });
    await capture("imported");
    await page.getByLabel("Invoice ID", { exact: true }).fill("1");
    await area.fill(bundles[1]);
    await verify.click();
    await form
      .getByText("Exact amount does not match this invoice.")
      .waitFor({ timeout: 30000 });
    assert.equal(await form.getByText(/terms matched/).count(), 0);
    console.log(
      "三份单笔证明包已导出，断网文件导入、粘贴与五种损坏拒绝均通过。恢复联网后核对真实发票，拒绝串单。",
    );
  }
  await nav("Batch payroll");
  await capture("payroll");
  assert.equal(await page.getByText(/\/ 100|risk reduction/i).count(), 0);
  const offsets = (await page.locator(".payout code").allInnerTexts()).map(
    (t) => parseInt(t, 10),
  );
  assert.equal(offsets.length, 2);
  assert.equal(
    await page.getByText("First to last dispatch").locator("b").innerText(),
    offsets[1] - offsets[0] + " s",
  );
  assert.equal(await page.locator(".findings details").count(), 4);
  assert.equal(await page.locator(".findings li").count(), 3);
  await btn("Add payee").click();
  await page
    .locator(".payee")
    .last()
    .locator("input")
    .first()
    .fill("0x" + "3".repeat(40));
  await page.locator(".payee").last().locator("input").last().fill("3.14");
  await btn("Shuffle").click();
  await btn("Preview policy").click();
  const policy = JSON.parse(await page.locator("pre").innerText());
  assert.equal(policy.destinations.list.length, 3);
  assert.deepEqual(policy.actions, ["withdraw"]);
  assert.equal(policy.confidential, true);
  assert.equal(
    Object.values(policy.limits.per_transaction)[0],
    "3220000000000000000",
  );
  assert.equal(Object.values(policy.limits.daily)[0], "8110000000000000000");
  await nav("1Click");
  for (const reverse of [false, true]) {
    if (reverse) await btn("Swap direction").click();
    await btn("Get live quote").click();
    await page.waitForFunction(
      () => Number(document.querySelector("output")?.textContent) > 0,
    );
    console.log(
      reverse ? "USDC → USDT" : "USDT → USDC",
      await page.locator("output").innerText(),
    );
  }
  await capture("quote");
  // 真实动态读取 salt，但绝不发送测试签名到外部。覆盖余额结构和用户切换。
  await page.evaluate(() => {
    window.ethereum = {
      request: async ({ method, params }) => {
        if (method === "eth_requestAccounts" || method === "eth_accounts")
          return ["0x" + "4".repeat(40)];
        if (method === "eth_chainId") return "0x38";
        if (method === "personal_sign") {
          const message = JSON.parse(
            new TextDecoder().decode(
              Uint8Array.from(params[0].slice(2).match(/../g), (h) =>
                parseInt(h, 16),
              ),
            ),
          );
          if (
            message.intents.length ||
            message.verifying_contract !== "intents.near"
          )
            throw new Error("签名目标异常");
          return "0x" + "11".repeat(64) + "1b";
        }
        throw new Error("不允许交易");
      },
    };
  });
  await page.route("**/v0/auth/authenticate", (route) => {
    const req = route.request().postDataJSON();
    assert.equal(req.signedData.standard, "erc191");
    assert.equal(
      Buffer.from(JSON.parse(req.signedData.payload).nonce, "base64").length,
      32,
    );
    return route.fulfill({ json: { accessToken: "test" } });
  });
  await page.route("**/v0/account/balances", (route) =>
    route.fulfill({
      json: {
        balances: [
          {
            tokenId: "nep141:bnb.omdep.near",
            available: "1000000000000000000",
            source: "private",
          },
        ],
      },
    }),
  );
  assert(await btn("Sign & check balance").isDisabled());
  await page.getByRole("checkbox").check();
  await btn("Sign & check balance").click();
  await page.getByText("BNB", { exact: true }).waitFor({ timeout: 15000 });
  assert(await btn("Sign & check balance").isDisabled());
  // 余额请求中途切换账户，迟到响应不能恢复旧余额。
  await page.route("**/v0/account/balances", async (route) => {
    await page.evaluate(() => {
      window.ethereum.request = async ({ method }) =>
        method === "eth_accounts" ? ["0x" + "5".repeat(40)] : "0x38";
    });
    return route.fulfill({
      json: {
        balances: [
          {
            tokenId: "nep141:bnb.omdep.near",
            available: "9000000000000000000",
            source: "private",
          },
        ],
      },
    });
  });
  await page.getByRole("checkbox").check();
  await btn("Sign & check balance").click();
  await btn("Sign & check balance").waitFor({ timeout: 20000 });
  assert.equal(await page.getByText("BNB", { exact: true }).count(), 0);
  // 模拟缺少 BSC 的钱包，必须先添加再切换。Logo 跳转保持页面上下文。
  await page.evaluate(() => {
    window.chainCalls = [];
    let chain = "0x1";
    window.ethereum.request = async ({ method }) => {
      if (method === "eth_chainId") return chain;
      if (method === "eth_requestAccounts" || method === "eth_accounts")
        return ["0x" + "4".repeat(40)];
      window.chainCalls.push(method);
      if (method === "wallet_addEthereumChain") return null;
      if (method === "wallet_switchEthereumChain") {
        if (!window.chainCalls.includes("wallet_addEthereumChain"))
          throw Object.assign(new Error("missing"), { cause: { code: 4902 } });
        chain = "0x38";
        return null;
      }
      throw Error("unexpected wallet call");
    };
  });
  await page.locator(".wallet button").first().click();
  await btn("Disconnect locally").click();
  await btn("Connect wallet").click();
  await page.waitForFunction(() => window.chainCalls.length >= 3);
  assert.deepEqual(await page.evaluate(() => window.chainCalls), [
    "wallet_switchEthereumChain",
    "wallet_addEthereumChain",
    "wallet_switchEthereumChain",
  ]);
  await page.locator("a.brand").click();
  await page.getByText("Mainnet beta", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.chainCalls?.length), 3);
  assert.deepEqual(errors, []);
  console.log(
    "四页验收通过，真实网络验证、双向报价与模拟钱包交互无控制台错误。",
  );
} finally {
  await browser?.close();
  await server.close();
}

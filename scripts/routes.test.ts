// 只允许四条已知页面路由回退，瓦片路径由独立服务处理。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
test("两种托管配置都支持尾斜杠且不会吞掉瓦片", () => {
  const { rewrites } = JSON.parse(readFileSync("apps/web/vercel.json", "utf8"));
  // Pages 原生回退保留地址栏路径，额外重写会触发首页规范化跳转。
  assert(!existsSync("apps/web/public/_redirects"));
  assert(!existsSync("apps/web/public/404.html"));
  const pages = ["verify", "invoices", "payroll", "oneclick"].flatMap((k) => [
    "/" + k,
    "/" + k + "/",
  ]);
  assert.deepEqual(
    rewrites.slice(1),
    pages.map((source) => ({ source, destination: "/index.html" })),
  );
  assert.deepEqual(rewrites[0], {
    source: "/log/tile/:path*",
    destination: "https://log.agentsonintents.com/tile/:path*",
  });
});

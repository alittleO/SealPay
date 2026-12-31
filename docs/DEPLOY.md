# 公网发布指南（Public Deployment Guide）

## 本次主网版本（Mainnet Release）

本地交付目录为 `deliverables/mainnet-7af3d34ae6c45e94/`，包含已验收的 `cloudflare/` 与 `vercel/`。请勿上传旧版 `*-preview.zip`、首审版 `mainnet-c5dc5930135ba2e2/` 或中间版 `mainnet-63918764d9608b86/`，这些版本不含本次跨链索引。交付目录不随 Git 提交。若要直接使用本地版本，在仓库根目录设置 `release="$PWD/deliverables/mainnet-7af3d34ae6c45e94"`，然后选择下文一种部署方式。不要上传整个交付目录。

## 重新生成发布目录（Release Staging）

在仓库根目录运行以下命令。需要 Node.js 24、pnpm 9 和已安装的依赖。构建只使用前端目录中的公开信息。不要把本地凭证复制到托管平台。

```bash
pnpm install --frozen-lockfile
pnpm stage:site
pnpm test:mainnet
node --import tsx scripts/check-withdrawals.mjs
pnpm test:pages
release="$PWD/.checks/publish/$(cat .checks/publish/current)"
```

发布脚本会检查静态文件类型、敏感标记及构建后的交易哈希，并按内容摘要生成两个独立目录。每次新增证据后重新执行。正式提交包含付款演示时还需运行 `pnpm test:mainnet`，确认真实回执和四个链上拒绝测试通过。测试通过前仅作预览，不要把尚未验收的版本作为实盘结果提交。

## 方案一 · Cloudflare Pages

站点使用 Pages 原生单页应用回退（SPA Fallback），请勿添加 `_redirects` 或顶层 `404.html`。`pnpm test:pages` 使用 Wrangler 和 Chromium 验证四个入口、尾斜杠、真实瓦片与错误路径，可通过 `WRANGLER_BIN` 指定本地程序。推荐从独立目录部署，首次发布需使用自己的账号登录并创建项目。将下方项目名改成实际可用名称。已有项目跳过创建命令。

```bash
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
pnpm dlx wrangler@4 login
pnpm dlx wrangler@4 pages project create sealpay-demo --production-branch main
```

在仓库根目录完成构建后，一条命令发布生产版。

```bash
(cd "$release/cloudflare" && pnpm dlx wrangler@4 pages deploy dist --project-name sealpay-demo --branch main)
```

目录内的 `functions/log/[[path]].js` 只代理格式正确的公开日志瓦片（Log Tiles）。上游固定为 `log.agentsonintents.com`，不转发本地凭证。必须连同同级的 `functions/` 部署，单独拖拽 `dist/` 会漏掉此功能。参见 [Cloudflare 直接上传说明](https://developers.cloudflare.com/pages/get-started/direct-upload/) 与 [单页应用路由](https://developers.cloudflare.com/pages/configuration/serving-pages/)。

## 方案二 · Vercel

首次使用前完成 `pnpm dlx vercel login`。以普通静态项目（Other）关联以下目录，关闭云端构建命令，输出目录使用当前目录。已有云项目也需检查项目设置未指向仓库根目录。

```bash
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
(cd "$release/vercel" && pnpm dlx vercel deploy --prod)
```

静态文件和 `vercel.json` 已放在同一目录。后者为四个页面配置单页应用回退（SPA Fallback），为 `/log/tile/` 配置固定上游重写（Rewrite）。新的内容摘要会产生新目录，再次部署时应选择同一个云项目。参见 [Vercel CLI 部署](https://vercel.com/docs/cli/deploy) 和 [重写规则](https://vercel.com/docs/rewrites)。

## 上线验收（Production Checks）

1. 在无钱包窗口直接打开 `/verify`、`/invoices`、`/payroll` 和 `/oneclick`，逐页刷新。先点验证发票（Verify invoice #1），核对实收 2.00 USDT、付款引用和核销区块 142409365。再核对七项硬件验证和三项网络检查。
2. 打开 `/mainnet-evidence.json` 和 `/near-withdrawals.json`，与仓库的公开证据比较。检查三笔 NEAR 出金链接和跨链序号（Bridge Origin Nonce）。核查两份部署记录和源码链接。如有付款，到区块浏览器核对真实代币合约、收款地址和金额。
3. 在开发者工具中检查 `/log/tile/…` 返回二进制瓦片而非首页 HTML。避免跨源问题被前端路由掩盖。
4. 检查未勾选风险确认时无法开票、核销或签名查询余额。独立核对每个前端请求的目标域名和钱包弹窗。
5. 不要在公开站点部署 `scripts/`、`secrets/`、`.env.local`、本机签名服务或钱包配置。发现异常时先回滚静态部署，不重新广播交易。

## 代码仓库（GitHub）

只在确认公开范围和目标仓库之后执行。先检查暂存文件，尤其是嵌套依赖、公开证据和截图。不要强制添加被忽略的文件。

```bash
git check-ignore .env.local secrets/run.json secrets/consent.json
git add .gitignore .env.example LICENSE package.json pnpm-lock.yaml pnpm-workspace.yaml README.md apps/web contracts packages/core scripts docs
git diff --cached --name-only
git diff --cached --check
git commit -m "Publish SealPay contracts, audit console and operator workflow"
git remote add origin "https://github.com/OWNER/SealPay.git"
git push -u origin main
```

替换 OWNER 为实际账号。若已有远程地址，先运行 `git remote -v` 核对，跳过添加远程仓库的命令。只向新的空仓库推送，不强制覆盖已有历史。

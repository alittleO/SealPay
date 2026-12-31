# 两分钟英文录屏提词稿（Two-Minute Demo Script）

录制前关闭钱包侧栏、终端和所有含凭证的窗口。用无钱包窗口打开 `/verify`，先等网络检查完成。另开标签页，预载 [核销日志（Settlement Logs）](https://bscscan.com/tx/0xaf546e3a8630e8ad24cc30fe53057e844a2b3335c744a209d66a37f161e631cb#eventlog) 和 [公开证据（Public Evidence）](../apps/web/src/data/mainnet-evidence.json)。建议语速每分钟约 125 个英文单词，留几秒切换画面。

在开头三秒叠加标题卡（Title Card），保留验证按钮和金额可见。

**Track: NEAR Intents — Confidential Intents | Nomination: Confidential Payments**

| 时间 | 画面（Screen） | 英文旁白（Voice-over） |
| --- | --- | --- |
| 0:00–0:15 | 显示标题卡，立即点击验证发票（Verify invoice #1）。鼠标指向应收与实收（Expected / Received）和收款人标记 | Nomination: Confidential Payments. Did the supplier get paid? Let’s verify invoice number one with SealPay. Two USDT expected, two received. The recipient and reference match. |
| 0:15–0:30 | 点击实收金额查看代币转账（Token Transfer），回到页面打开回执（View receipt），展示代币转出地址（BSC token sender），再展示省略付款人地址的回执条款 | This transfer confirms delivery on BNB Smart Chain. The NEAR confidential receipt gives the supplier a reference for this specific order. It leaves out the customer’s treasury address. |
| 0:30–0:48 | 展示第 24065 号叶节点、六个兄弟哈希和见证者检查点（Witness Checkpoint），再展示核销事件（InvoiceSettled） | Six hashes connect this receipt to a signed NEAR Witness checkpoint. SealPay’s contracts verify the signature, inclusion and invoice terms. The vault marks the receipt as used. A merchant could use this event to release an order. |
| 0:48–1:09 | 点击重放回执（Replay receipt），展示已用标记。依次修改金额、收款人和隐私标记，对比两行根哈希（Merkle Roots） | Try the receipt again. The vault says the invoice is already settled. Changing the amount, recipient or privacy flag breaks the same inclusion proof. See how the roots differ? You can repeat every check against mainnet without a wallet or gas. |
| 1:09–1:29 | 在主网证据（Mainnet evidence）中打开两笔发薪的独立证明，指向金额与不同的叶索引 | One eight-USDT deposit also funded two payroll payments. Alice received two thirteen and Bob received two sixty. The agent waited a random interval before each payout. Each has a separate receipt and a separate transfer. |
| 1:29–1:44 | 展示合约（Contracts）的源码匹配入口，再展示网络检查（Network checks）。切到发薪规划（Batch payroll） | You can inspect both contracts, check the agent’s hardware report and plan a batch here. Only the local operator can send those payments under a limited grant. |
| 1:44–2:00 | 回到主网风险提示（Mainnet beta），展示 README 威胁模型（Threat Model） | Our team controls all three demo recipients. Amounts and timing remain public. Publishing these transactions together links them. Keep real payroll receipts private. The service is experimental and funds can be lost. |

录制时只运行只读检查（Read-only Checks）。若网络超时，重新等待真实结果。无需重签、重付或重新部署。

# 主网演示运行手册（Mainnet Runbook）

## 已完成的演示（Completed Run）

第 1 号发票与两笔发薪均已完成。只复核结果时请使用 `pnpm build` 和 `pnpm test:mainnet`。原入池单已使用，切勿重付或续单。下方实盘流程供独立演示参考。已广播交易在钱包里选择“取消”可能会消耗原序号，导致自动恢复停止。遇到这种情况先核对替换交易的哈希、输入和收据，切勿直接解除锁定。

## 准备工作（Preflight）

使用独立小额演示钱包（Demo Wallet）和三个由演示者控制的不同收款地址。当前部署已生效，切勿重新部署或复用过往充值地址。NEAR 代理服务是实验性主网服务，存在全部损失或失去访问权限的风险。

- 使用 `.env.example` 作为字段说明。文件不存在时才新建 `.env.local`，权限设为 600。不要截图或打印配置。将 `secrets/` 保存在私有存储，目录权限为 700，内含恢复运行所需的账户密钥、授权凭证和幂等键（Idempotency Keys）。
- 此实例通过 `secrets/wallet-deploy.json` 读取 MetaMask 部署记录。切勿将签名服务暴露到公网。仅复现审计站点无需实盘凭证。新运营者如使用独立部署，必须使用自己的部署记录，不能继承演示者的付款权限。
- 主网演示固定使用 BSC 56 和 18 位精度的 USDT。每次广播前重新确认 Gas 单价、金额、目的地和不可逆风险。脚本拒绝高于 0.1 Gwei 的单价。下列实盘命令会产生真实操作，只有得到相应阶段授权后才能使用。

## 所有者确认与策略（Owner Consent and Policy）

先执行 `pnpm verify:tee`。下面的预览命令对已有代理仅读取第一版策略。只有尚未创建的代理才会请求待签预览。

```bash
SEALPAY_APPROVAL=agent-review pnpm demo:agent --live --review
```

核对 [官方 SDK 的所有者要求](https://github.com/NEAR-Intents-Agent-API/sdk-typescript#create-an-agent)、适用的所有者条款（Owner Terms）、[OutLayer 条款](https://app.outlayer.ai/terms)、[1Click 开发者条款](https://docs.near-intents.org/security-compliance/terms-of-service)及服务端返回的完整风险声明。保留实际确认的原文、版本、时间和授权范围。网页上的风险勾选仅用于当前用户当前操作，不能代替他人的代理授权。不要把未展示的文件记录为已签收。

预览中的附款（Attached Deposit）单独显示，单位为 yoctoNEAR，1 NEAR 等于 10²⁴ yoctoNEAR。即使中继方代付 Gas，仍需单独核对附款。确认后才运行 `SEALPAY_APPROVAL=agent pnpm demo:agent --live`。创建请求包含首次授权（Initial Grant），检查其安装结果和策略同步状态，避免再次发放令牌。不得把账户全权密钥、令牌或已签委托复制到浏览器。

当前演示沿用第一版策略（Policy Revision 1），不签第二版。USDT 单笔上限 2.72、每日上限 7、每小时最多 3 次。独立的美元预算（USD Budget）分别为每日 9、每周 27、每月 71。三笔最多合计扣 6.97 USDT，按最低入池报价计算剩余 0.93 USDT。每日资产额度最少只剩 0.03 USDT，取回资金可能要等下一个计费周期。

执行 `pnpm demo:preflight` 只读预检（Dry Run）。检查授权与凭证、白名单、策略同步、原订单和三笔精确输出报价。入池前只容许 `insufficient_balance` 提示，出金前不允许任何告警。需确保授权剩余时间超过 48 小时，商户钱包已通过独立来源预留至少 0.00027 BNB。这个数值是两笔 Gas 硬顶之和，实际费用按上链结果计算。不要由入金地址直接向商户提供 Gas，否则公开转账将关联双方。公开演示的证据清单仍会把这组交易放在一起。

## 入池与发票（Deposit and Invoice）

确认白名单、三笔预算、隐私池风险和演示证据公开范围。留池资金由第三方服务处理，能否取回和取回成本尚不确定。不要直接向历史订单付款。需要向钱包发请求时，本地预览站和签名页都使用 4179 端口，先关闭本项目的预览进程。

```bash
SEALPAY_APPROVAL=invoice pnpm demo:invoice --live --wallet
```

在 Edge 打开 `http://localhost:4179/invoice`，第一步选择 SealPay-Deployer；开票和核销均切换至 SealPay-Merchant，并在 MetaMask 允许该站点访问商户账户。只向入金单指定地址转入一次 8 USDT，不批准代币额度。按顺序确认入池、开票、核销。三笔 BSC 费用保护上限分别为 0.000011、0.000070、0.000200 BNB。第二笔开票完成后，代理会按策略发起商户出金，到账 2.00 USDT，最高扣 2.08 USDT。发票原文及随机盐保存在本地私有状态，勿上传。第三笔提交已收到的证明。预期到账（Expected Output）至少 7.95 USDT，最低报价（Minimum Output）至少 7.90 USDT。入池后再核验实际余额是否覆盖三笔扣款上限及 0.50 USDT 留池安全线。每次确认只提交原交易哈希，节点索引等待上限为 15 秒。只有钱包确实未发出交易、所有旧弹窗均已关闭、最新与待处理序号均未变化时才可解锁。

## 发薪与证据（Payroll and Evidence）

取得独立授权后才运行 `SEALPAY_APPROVAL=payroll pnpm demo:payroll --live`。本次沿用同一笔入池。指定 Alice 2.13 USDT、Bob 2.60 USDT，地址与金额绑定，保留随机时间间隔。每笔最多附加 0.08 USDT 桥费，保留至少 0.50 USDT。每笔都核实独立的操作标识、回执、签名检查点、包含证明和 BSC 转账事件。

完成后执行 `pnpm stage:site`、`pnpm test:web`、`pnpm test:mainnet`。对照公开数据和区块浏览器，确认四项对抗测试是主网合约返回的预期错误。不要用本地测试样本冒充实盘回执。

## 断点恢复（Recovery）

- 拒绝原因（Rejection Reasons）在本地签名页以固定错误码和中文提示展示。例如 `MERCHANT_BNB_LOW` 表示商户的网络费余额不足，`GRANT_LIFETIME` 表示授权剩余时间不足，`QUOTE_OVER_CAP` 表示报价超过扣款上限。出金中止时查看终端的 `failure_code`，敏感或格式异常的内容会显示为 `REDACTED`。错误提示本身不能证明付款未发出。
- 钱包已签名但页面断开时，核对钱包活动，仅提交原交易哈希。不要新建订单或再次转账。
- 出金恢复（Withdrawal Recovery）先按原幂等键查询，只有钱包忙或提供方限流明确拒绝且不可用原键重试时才退避换键，最多重试五次。超时或结果不确定（UNCERTAIN）不能换键，详见 [状态与错误](https://docs.near-intents.org/integration/agent-api/status-and-errors)。
- 请求超时、授权未生效、订单过期或操作状态不确定时，保留原幂等键，查询原操作。脚本的未签预览仅在服务确认已过期且未签署时才能重新生成。
- 保留最近一次完整的私有状态。Linux 内核文件锁（flock）随进程终止释放，保留空闲锁文件属于正常情况。禁止删锁或删状态后重试。
- 结束后核对剩余余额、授权状态及到期日。另行确认后才能处理留存资金或撤销权限。公开资料会关联演示地址，真实发薪不应公开成组凭证。

## 人工恢复边界（Manual Recovery）

以下操作都需单独核对原交易与授权。严禁把命令批量执行。真实操作需在执行前确认金额、Gas 和收款人。

- 明确未发送（Proven Refusal）时，使用 `SEALPAY_APPROVAL=retry node --import tsx scripts/retry-refusal.ts --live --step=invoice --confirm-unspent`。可将 `invoice` 替换为 `first`、`second` 或指定取回序号。仅归档唯一失败记录、释放原键和重试次数，保留请求摘要。原步骤需重新预检。服务端须明确返回 `never_executed`、`never_submitted` 或已知未发送错误。[官方 SDK](https://github.com/NEAR-Intents-Agent-API/sdk-typescript) 将 `above_max_amount_in` 列为未发送。仅当原键索引与单笔状态都返回 `FAILED` 和相同的拒绝码，且无交易、退款或部分执行迹象时，才允许人工换键。原金额、收款人和扣款上限不变，须等待报价回落。仅有 `FAILED` 或已退款不能换键。
- 终态归档（Terminal Archiving）与重试互斥。决定放弃原演示付款、只取回剩余余额时，先用 `SEALPAY_APPROVAL=return node --import tsx scripts/return-balance.ts --live` 查询。脚本逐笔核对原键和操作编号，遇到没有本地回执的终态时会停止并显示所需的确认参数。仅 `SUCCESS`、`REFUNDED`、`FAILED` 可归档。成功但缺回执时，先核实原收款人是否到账。处理中、状态不明、需要复核、查询不到或结果冲突时不能归档。
- 确认归档（Archive Confirmation）需在上述查询命令后单独添加脚本提示的参数，例如 `--archive-terminal=invoice:FAILED`。如有多项，按提示用逗号分隔并逐项核对。脚本会再次查询，全部一致后才将原键、操作编号和终态一起写入本地恢复点。归档不会发起转账、补造回执或释放原键。归档后只能取回余额，不能恢复演示付款。禁止与 `--confirm-return` 同时使用。已归档的取回序号也不能再用，继续取回请使用下一个序号。
- 原哈希恢复（Original Hash Recovery）适用于已签名且仍保存本地待确认请求的交易。优先在页面提交原交易哈希。若本地服务中断，核对原交易成功、账户、序号及发票事件后，可在原 `--wallet` 命令后追加 `--resume-create=已广播的开票哈希`，入金和核销分别使用 `--resume-fund` 和 `--resume-settle`。不要把入金或付款哈希填作开票哈希。恢复开票成功会继续执行已批准的代理付款，需先确认金额和收款人。禁止删除状态、解除已广播交易的锁或再签一笔。
- 智能账户（Smart Account）可能把商户签名包装为委托管理器（Delegation Manager）的 `redeemDelegations`。核验器只识别本次验证过的单个商户自委托和单次零原生币合约调用，核对内层金库、完整调用数据、授权实现及链上事件。不同实现、批处理或额外权限均会停止。脚本不签发委托。首次启用的账户代码会留在链上，核销不会自动移除它。
- 替换交易（Replacement）优先按原序号自动查找。已存原哈希的步骤可在发票命令后加 `--replacement-fund=加速后的交易哈希`，另两步对应 `create` 与 `settle`。账户、序号、接收合约、调用数据和原生币金额均须一致。仅在链上明确回滚后，使用 `--retry-reverted=已回滚交易哈希` 归档并停止。恢复时仍需重新确认。
- 订单续期（Deposit Renewal）只允许服务端已返回 `FAILED/deposit_expired`、没有付款迹象且无本地交易的原单。先核实旧地址未收款，再用 `SEALPAY_APPROVAL=agent pnpm demo:agent --live --renew-deposit` 申请新订单。报价截止后服务可能继续跟踪旧单一天，参见[官方入金说明](https://docs.near-intents.org/integration/agent-api/funding)。续单要求剩余授权超过 48 小时。若原单转为过期的时间晚于授权到期前 48 小时，本授权下无法续单，需停止并独立确认新授权。
- 余额取回（Balance Return）只向原白名单内商户提取，启动后停止普通演示出金。每次独立确认，用 `SEALPAY_APPROVAL=return node --import tsx scripts/return-balance.ts --live --seq=序号 --amount=到账金额 --merchant=已核对的商户地址 --confirm-return`。序号从 1 开始，恢复同一次操作必须使用相同参数。单笔到账最多 2.64 USDT，需为桥费留 0.08 USDT。受有效授权、可用路线和剩余额度约束，不能保证取尽尾款。授权过期不会自动续签。
- 硬件证明不可用时，不发送代理凭证或绕过验证。可先在 BscScan 只读核对钱包交易，待可信执行环境（TEE）恢复后用原操作继续。生产合约固定见证者公钥，若发生换钥需先核对兼容性。

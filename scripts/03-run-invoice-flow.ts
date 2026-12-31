// 复用已部署的主网合约和唯一充值单。真实写入仅在显式批准后进行。
import { retryTiles } from "./recovery.js";
import { loadDeployments, walletSender } from "./wallet-deploy.js";
import { preflight } from "./preflight.js";
import {
  limits,
  acceptWalletHash,
  checkMerchantGas,
  digest,
  stepSender,
  reconcileWallet,
  releaseRevert,
  rememberWalletHash,
  walletInvoice,
  type Step,
} from "./wallet-invoice.js";
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isHash,
  keccak256,
  parseEventLogs,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { invoiceAmount, requiredBalance, invoiceMax } from "./budget.js";
import {
  BSC_ASSETS,
  bscGasPrice,
  gasPriceCap,
  CONFIDENTIAL_INVOICE_VAULT_ABI as abi,
  NEAR_LOG_LIGHT_CLIENT_ABI as lightAbi,
  NEAR_WITNESS_PUBLIC_KEY_HEX,
  buildVerifiedReceiptBundle,
  checkpointArgs,
  verifyWitnessEnvelope,
} from "@sealpay/core";
import {
  address,
  asset,
  checkPolicy,
  checked,
  ensure,
  funding,
  required,
  Stop,
  run,
  save,
  waitForSuccess,
} from "./runtime.js";
import {
  balance,
  confirmDelivery,
  pay,
  publicBsc,
  publish,
} from "./payments.js";

await run("invoice", async (s, api) => {
  ensure(
    s.deposit && s.notice && s.agent && s.grant,
    "请先完成 Agent 初始化。",
  );
  await checkPolicy(api, s);
  // 显式选择钱包模式时，整个签名过程由 MetaMask 完成。
  const useWallet = process.argv.includes("--wallet");
  ensure(
    useWallet || !s.walletRequest,
    "存在未确认的钱包交易，禁止改用其他方式签名。",
  );
  const pk = useWallet ? undefined : required("BSC_DEPLOYER_PRIVATE_KEY");
  ensure(!pk || /^0x[\da-f]{64}$/i.test(pk), "专用私钥格式错误。");
  const payer = pk ? privateKeyToAccount(pk as Hex) : undefined;
  const sender = payer?.address ?? walletSender();
  const merchantSigner = useWallet
    ? undefined
    : privateKeyToAccount(required("BSC_MERCHANT_PRIVATE_KEY") as Hex);
  ensure(
    !merchantSigner || merchantSigner.address === s.recipients[0],
    "商户签名账户错误。",
  );
  const deposit = s.deposit;
  const client = publicBsc();
  ensure(
    (await client.getChainId()) === 56 && (!s.sender || s.sender === sender),
    "网络或发送账户不符。",
  );
  s.sender = sender;
  const issuer = stepSender(s, "create");
  ensure(!s.returns, "已进入取回模式，不再开始演示付款。");
  const creates = loadDeployments();
  async function deployed(name: string, prefix: string) {
    const log = creates.find((t) => t.contractName === name);
    const target = address(
      process.env["VITE_" + prefix + "_ADDRESS"] || log?.contractAddress || "",
    );
    const tx = log?.hash || required(prefix + "_DEPLOY_TX");
    ensure(isHash(tx), "缺少部署交易哈希。");
    const receipt = await client.getTransactionReceipt({ hash: tx });
    ensure(
      receipt.status === "success" &&
        receipt.contractAddress &&
        getAddress(receipt.contractAddress) === target &&
        getAddress(receipt.from) === sender,
      "部署交易与地址或发送账户不符。",
    );
    return { target, tx };
  }
  const v = await deployed("ConfidentialInvoiceVault", "INVOICE_VAULT");
  const l = await deployed("NearLogLightClient", "LIGHT_CLIENT");
  ensure(
    (await client.readContract({
      address: v.target,
      abi,
      functionName: "lightClient",
    })) === l.target &&
      (await client.readContract({
        address: l.target,
        abi: lightAbi,
        functionName: "WITNESS_PUBLIC_KEY",
      })) ===
        "0x" + NEAR_WITNESS_PUBLIC_KEY_HEX,
    "合约配置不匹配。",
  );
  const contracts = {
    vault: v.target,
    lightClient: l.target,
    vaultTx: v.tx,
    lightClientTx: l.tx,
  };
  ensure(
    !s.contracts || JSON.stringify(s.contracts) === JSON.stringify(contracts),
    "本次运行合约已改变。",
  );
  s.contracts = contracts;
  save(s);

  async function send(name: Step, to: Address, data: Hex) {
    const limit = limits[name];
    const from = stepSender(s, name);
    const call = { name, from, to, data };
    const signer = name === "fund" ? payer : merchantSigner;
    const resume = process.argv
      .find((a) => a.startsWith("--resume-" + name + "="))
      ?.split("=")[1];
    if (resume !== undefined && !s.hashes[name]) {
      ensure(
        useWallet && isHash(resume),
        "恢复时须使用钱包模式及已广播的完整哈希。",
      );
      await acceptWalletHash(client, s, call, resume);
    }
    if (!s.hashes[name] && !signer) {
      if (name === "fund" && !s.walletRequest)
        await checkMerchantGas(client, s);
      await walletInvoice(client, s, call, async () => {
        await checkPolicy(api, s);
        if (name === "fund") await checkDeposit();
      });
    } else if (!s.hashes[name] && signer) {
      // 命令行本地签名时先保存哈希，广播超时不重新付款。
      if (name === "fund") await checkDeposit();
      const estimate = await client.estimateGas({
        account: from,
        to,
        data,
      });
      const gas = (estimate * 12n) / 10n;
      ensure(gas <= limit, "实时 Gas 用量超出批准上限。");
      // 先模拟、再逐笔取价，不沿用部署或上一笔的报价。
      const gasPrice = await bscGasPrice(client);
      const nonce = await client.getTransactionCount({
        address: from,
        blockTag: "pending",
      });
      ensure(
        nonce ===
          (await client.getTransactionCount({
            address: from,
            blockTag: "latest",
          })),
        "账户有待处理交易。",
      );
      ensure(
        s.unlockNonce === undefined || s.unlockNonce === nonce,
        "禁止更换已解锁的原序号。",
      );
      delete s.unlockNonce;
      const raw = await signer.signTransaction({
        type: "legacy",
        chainId: 56,
        to,
        data,
        gasPrice,
        gas,
        nonce,
      });
      rememberWalletHash(
        s,
        {
          name,
          nonce,
          digest: digest(call),
          gas: gas.toString(),
          price: gasPrice.toString(),
        },
        keccak256(raw),
      );
      ensure(
        (await client.sendRawTransaction({ serializedTransaction: raw })) ===
          s.hashes[name],
        "广播哈希异常。",
      );
    }
    const replacement = process.argv
      .find((a) => a.startsWith("--replacement-" + name + "="))
      ?.split("=")[1];
    ensure(!replacement || isHash(replacement), "无效加速交易哈希。");
    const mined = await reconcileWallet(
      client,
      s,
      call,
      save,
      replacement as Hex | undefined,
    );
    // reconcileWallet 已核对外层交易双方，委托模式另对内层金库地址和完整调用逐字节核验。
    if (mined.status === "reverted") {
      const approval = process.argv
        .find((a) => a.startsWith("--retry-reverted="))
        ?.split("=")[1];
      releaseRevert(s, name, mined, approval);
      throw new Stop("已记录回滚交易，未重发。核对后可重启流程。");
    }
    ensure(mined.status === "success", "交易未成功。");
    if (mined.gasUsed > limit || mined.effectiveGasPrice > gasPriceCap)
      console.warn("BSC_FEE_OVER_CAP · 已确认同一调用，请核对实际 Gas 成本。");
    return mined;
  }

  const merchant = s.recipients[0].toLowerCase() as Address;
  const amount = invoiceAmount;
  async function checkDeposit() {
    await checkMerchantGas(client, s);
    await preflight(api, s);
    ensure(
      (await checked(
        () =>
          client.readContract({
            address: BSC_ASSETS.USDT.contractAddress,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [sender],
          }),
        "RPC_UNAVAILABLE",
      )) >= funding,
      "USDT 不足。",
      "PAYER_USDT_LOW",
    );
  }
  await send(
    "fund",
    BSC_ASSETS.USDT.contractAddress,
    encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [deposit.address, funding],
    }),
  );
  await confirmDelivery(s.hashes.fund, deposit.address, funding, sender);
  await waitForSuccess(api, s.operations.deposit);
  if (!s.keys.invoice)
    ensure(
      (await balance(api, s)) >= requiredBalance(0),
      "余额不足以支付三笔最高扣款并保留安全线。",
    );

  // 固定本次条款哈希，重启后才能严格比对待核验的开票交易。
  ensure(
    !s.invoiceTermsHash || s.invoiceTerms,
    "缺少原发票条款，禁止更换承诺。",
  );
  s.invoiceTerms ??= JSON.stringify({
    merchant,
    asset,
    amount,
    nonce: crypto.randomUUID(),
  });
  const hash = keccak256(toHex(s.invoiceTerms));
  ensure(
    !s.invoiceTermsHash || s.invoiceTermsHash === hash,
    "原条款与承诺不符。",
  );
  s.invoiceTermsHash = hash;
  save(s);
  const created = await send(
    "create",
    v.target,
    encodeFunctionData({
      abi,
      functionName: "createInvoice",
      args: [hash, merchant, asset, amount, "bsc", true, 0n],
    }),
  );
  const event = parseEventLogs({
    abi,
    eventName: "InvoiceCreated",
    logs: created.logs,
  }).find((e) => getAddress(e.address) === v.target);
  ensure(
    event &&
      getAddress(event.args.merchant) === issuer &&
      event.args.termsHash === hash,
    "发票事件不符。",
  );
  const invoiceId = event.args.invoiceId;
  s.invoiceId = invoiceId.toString();
  save(s);
  const getInvoice = () =>
    client.readContract({
      abi,
      address: v.target,
      functionName: "getInvoice",
      args: [invoiceId],
    });
  const inv = await getInvoice();
  const resumeSettle = process.argv
    .find((a) => a.startsWith("--resume-settle="))
    ?.slice("--resume-settle=".length);
  // 核销已上链但本地没有哈希时，仅允许用原始锁、原回执和交易哈希核对结果。
  const recovering =
    useWallet &&
    s.walletRequest?.name === "settle" &&
    !!resumeSettle &&
    isHash(resumeSettle);
  ensure(
    !resumeSettle ||
      (s.payments.invoice && (s.hashes.settle === resumeSettle || recovering)),
    "核销恢复只允许读取原有付款记录。",
  );
  ensure(
    getAddress(inv.merchant) === issuer &&
      inv.termsHash === hash &&
      inv.expectedRecipient === merchant &&
      inv.expectedAmount === amount &&
      inv.expectedChain === "bsc" &&
      inv.expectedAsset === asset &&
      inv.exactOutput &&
      inv.requireConfidential &&
      (!inv.settled || (s.payments.invoice && (s.hashes.settle || recovering))),
    "发票条款不符或已被他人核销。",
  );
  const payment =
    s.payments.invoice ??
    (await pay(
      api,
      s,
      "invoice",
      merchant,
      amount,
      invoiceMax,
      inv.expectedReference,
    ));
  const ckpt = verifyWitnessEnvelope(
    payment.checkpoint.payload,
    payment.checkpoint.signature,
  );
  const bundle = await retryTiles(() =>
    buildVerifiedReceiptBundle(payment.receipt, ckpt),
  );
  const nullifier = keccak256(toHex(bundle.opening.resourceId));
  ensure(
    !inv.settled || inv.settledNullifier === nullifier,
    "已核销发票与本地付款回执不符。",
  );
  const settled = await send(
    "settle",
    v.target,
    encodeFunctionData({
      abi,
      functionName: "settleWithCheckpointAndReceipt",
      args: [invoiceId, checkpointArgs(ckpt), bundle.solidityProof],
    }),
  );
  const result = await getInvoice();
  const settledEvents = parseEventLogs({
    abi,
    eventName: "InvoiceSettled",
    logs: settled.logs,
  }).filter((e) => getAddress(e.address) === v.target);
  ensure(
    settledEvents.length === 1 &&
      settledEvents[0].args.invoiceId === invoiceId &&
      getAddress(settledEvents[0].args.merchant) === issuer &&
      settledEvents[0].args.correlationNullifier === nullifier &&
      result.settled &&
      result.settledNullifier === nullifier,
    "核销结果不符。",
  );
  publish(s);
  console.log("发票已核销", s.hashes.settle);
});

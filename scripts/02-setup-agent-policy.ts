// 创建 Agent 并把首个 Grant 一并纳入同一份 Owner 签名。此阶段不转入资金。
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { checkGrant, retireDeposit } from "./preflight.js";
import { reviewPolicy } from "./policy-review.js";
import { matchesDeposit } from "./budget.js";
import {
  accessKey,
  createGrantCredential,
  matchesPolicy,
  ownerKey,
  signCreation,
  verifyAgentCreateIntent,
} from "@sealpay/core/node";
import {
  address,
  asset,
  checkPolicy,
  ensure,
  funding,
  policyFor,
  requestKey,
  run,
  save,
  resumeCreation,
  expiredCreation,
} from "./runtime.js";

// 预审只向服务请求待签文本，既不签名，也不提交已签请求或申请充值地址。
const reviewOnly = process.argv.includes("--review");
await run(reviewOnly ? "agent-review" : "agent", async (s, api) => {
  if (process.argv.includes("--renew-deposit"))
    ensure(!reviewOnly && s.grant && s.agent, "只可为已有授权续订订单。");
  if (reviewOnly && s.grant) {
    const record = JSON.parse(
      readFileSync("secrets/agent-confirmation.json", "utf8"),
    );
    ensure(
      record.ownerId === s.ownerId &&
        record.commitment === s.credential?.commitment &&
        record.expires === s.expires,
      "原确认记录不匹配。",
    );
    await reviewPolicy(api, s, record.policy);
    console.log("已核对第一版策略，没有生成新策略或提交签名。");
    return;
  }
  if (reviewOnly) {
    ensure(
      !s.grant && !s.signed && !s.operations.create,
      "已有授权或提交记录，请核查原操作。",
    );
  }
  const network = await api.getNetwork();
  ensure(
    network.network === "mainnet" &&
      network.supported_owner_types.includes("near") &&
      network.contract_id === "outlayer.near",
    "不支持所需的 NEAR Owner 或合约。",
  );
  if (!s.grant) {
    // 激活单已绑定本地所有者，禁止覆盖刚激活的账户或丢弃其唯一密钥。
    const configured = !s.keys.create && process.env.NEAR_OWNER_PRIVATE_KEY;
    ensure(
      !configured || !s.ownerSecret || configured === s.ownerSecret,
      "已生成专用 NEAR 所有者，环境中的账户密钥与其不同，已停止。",
    );
    const secret =
      configured || s.ownerSecret || process.env.NEAR_OWNER_PRIVATE_KEY;
    const id = configured
      ? process.env.NEAR_OWNER_ACCOUNT_ID
      : s.ownerId || process.env.NEAR_OWNER_ACCOUNT_ID;
    ensure(!id || secret, "缺少专用 Owner 的全权密钥。");
    const signer = ownerKey(secret, id);
    ensure(
      !s.ownerId || signer.owner.account_id === s.ownerId,
      "所有者与本地记录不同。",
    );
    s.ownerId = signer.owner.account_id;
    if (!secret) s.ownerSecret = signer.key.toString();
    save(s);
    console.log("NEAR Owner 公开账户", s.ownerId);
    ensure(
      await accessKey(signer.owner),
      "未检测到有效全权密钥。请核实 RPC 与隐式账户激活状态，禁止自动转入 NEAR。",
    );
    s.credential ??= createGrantCredential();
    s.expires ??= new Date(Date.now() + 7 * 86400_000).toISOString();
    save(s);
    const grant = {
      label: "SealPay USDT",
      credential: s.credential.commitment,
      expires_at: s.expires,
    };
    const policy = policyFor(s.recipients);
    ensure(
      Boolean(s.operations.create) === Boolean(s.signed),
      "授权记录不完整，请先核查原操作。",
    );
    if (!s.operations.create && !s.signed) {
      const preview = () =>
        api.generateIntent(
          {
            type: "agent_create",
            name: "SealPay",
            owner: signer.owner,
            grant,
            policy,
          },
          requestKey(s, "create"),
        );
      let generated = await preview();
      // 服务会按幂等键回放已失效的待签预览。只有服务确认创建失败且从未签名时才换键。
      if (Date.parse(generated.expires_at) <= Date.now()) {
        const prior = await api.getStatus(generated.correlation_id);
        ensure(
          prior.type === "agent_create" &&
            prior.status === "FAILED" &&
            expiredCreation(prior.failure_code) &&
            prior.correlation_id === generated.correlation_id &&
            !s.accepted &&
            !s.agent &&
            !s.signed &&
            !s.operations.create,
          "上次创建结果未确定，已保留原记录，禁止重复创建。",
        );
        delete s.keys.create;
        generated = await preview();
      }
      ensure(
        generated.status === "PENDING_SIGNATURE" &&
          Date.parse(generated.expires_at) > Date.now() + 30_000,
        "预览已经失效或即将失效，未签名。",
      );
      verifyAgentCreateIntent(generated, { grant });
      ensure(
        matchesPolicy(generated.preview.policy, policy) &&
          generated.signer.type === "near" &&
          generated.signer.account_id === s.ownerId &&
          (!generated.signer.public_key ||
            generated.signer.public_key === signer.owner.public_key),
        "待签内容不匹配。",
      );
      ensure(
        generated.intent.standard === "nep366" &&
          generated.intent.payload.actions.length === 1,
        "不是单一 NEAR 委托操作。",
      );
      const action = generated.intent.payload.actions[0].params;
      ensure(
        generated.intent.payload.receiverId === "outlayer.near" &&
          action.methodName === "store_wallet_policy" &&
          /^\d+$/.test(action.deposit) &&
          /^\d+$/.test(action.gas),
        "接收方、方法或金额格式异常。",
      );
      console.log(
        "outlayer.near 存储附款（yoctoNEAR）",
        action.deposit,
        "代付 Gas",
        action.gas,
      );
      let approved: { depositYocto: bigint; maxGas: bigint } | undefined;
      s.notice = generated.preview.summary;
      console.log(s.notice, JSON.stringify(policy, null, 2));
      if (reviewOnly) {
        save(s);
        console.log(
          "仅完成待签预览，签署截止时间",
          generated.expires_at,
          "未签名、未提交、未入金。",
        );
        return;
      }
      let confirmedAt: string;
      if (process.argv.includes("--confirmed-preview")) {
        // 仅允许此前由所有者明确确认的原文和权限。未核对的条款不写成已接受。
        const record = JSON.parse(
          readFileSync("secrets/agent-confirmation.json", "utf8"),
        );
        const consent = JSON.parse(
          readFileSync("secrets/consent.json", "utf8"),
        );
        ensure(
          record.ownerId === s.ownerId &&
            consent.ownerId === s.ownerId &&
            record.answer === "确认完整预览，签名创建并继续 8 USDT 计划" &&
            record.termsRecord === consent.recordedAt &&
            Date.parse(record.recordedAt) >= Date.parse(consent.recordedAt) &&
            Date.parse(record.recordedAt) <= Date.now() &&
            record.summary === generated.preview.summary &&
            record.expires === grant.expires_at &&
            Date.parse(record.expires) > Date.now() &&
            record.commitment === grant.credential &&
            matchesPolicy(record.policy, policy),
          "已确认的预览、期限或权限不匹配，未签名。",
        );
        confirmedAt = record.recordedAt;
        if (action.deposit !== "0") {
          const cost = JSON.parse(
            readFileSync("secrets/agent-cost-confirmation.json", "utf8"),
          );
          ensure(
            cost.previewRecord === record.recordedAt &&
              cost.receiver === "outlayer.near" &&
              cost.method === action.methodName &&
              cost.depositYocto === action.deposit &&
              cost.maxGas === "100000000000000" &&
              BigInt(action.gas) <= BigInt(cost.maxGas) &&
              Date.parse(cost.recordedAt) >= Date.parse(record.recordedAt) &&
              Date.parse(cost.recordedAt) <= Date.now(),
            "存储附款与已确认的数量或权限不一致。",
          );
          approved = {
            depositYocto: BigInt(cost.depositYocto),
            maxGas: BigInt(cost.maxGas),
          };
          confirmedAt = cost.recordedAt;
        }
      } else {
        const prompt = createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        try {
          ensure(
            (await prompt.question(
              "确认已阅读并接受 Owner Terms、OutLayer 条款及上述风险，输入 ACCEPT 继续：",
            )) === "ACCEPT",
            "未确认条款。",
          );
          if (action.deposit !== "0") {
            const entered = await prompt.question(
              "核对 outlayer.near 的存储附款，确认时输入上述精确的 yoctoNEAR 数量：",
            );
            ensure(entered === action.deposit, "未确认本次附款。");
            approved = {
              depositYocto: BigInt(entered),
              maxGas: BigInt(action.gas),
            };
          }
        } finally {
          prompt.close();
        }
        confirmedAt = new Date().toISOString();
      }
      // 用户审阅时区块高度会继续变化，签名前必须重新读取密钥和区块高度。
      const access = await accessKey(signer.owner);
      ensure(
        access && Date.parse(generated.expires_at) > Date.now() + 30_000,
        "密钥或授权预览已失效，请重新审阅。",
      );
      s.accepted = confirmedAt;
      const signed = signCreation(generated.intent, signer, access, approved);
      s.agent = generated.agent_id;
      s.signed = JSON.stringify(signed);
      s.operations.create = generated.correlation_id;
      save(s);
    }
    const result = await resumeCreation(api, s);
    ensure(
      result.type === "agent_create" &&
        result.details.grant_install === "installed" &&
        result.details.grant &&
        result.details.agent_id === s.agent,
      "授权尚未安装，请核实。",
    );
    s.grant = result.details.grant.grant_id;
    delete s.signed;
    save(s);
  }
  ensure(s.agent, "缺少 Agent");
  for (let i = 0; i < 30; i++) {
    if ((await api.getPolicy(s.agent)).provider_policy_synced) break;
    await sleep(2000);
  }
  await checkPolicy(api, s);
  await checkGrant(api, s, 48);
  if (process.argv.includes("--renew-deposit") && s.deposit)
    await retireDeposit(api, s);
  if (!s.deposit) {
    const result = await api.deposit(
      s.agent,
      { origin_asset: asset, amount: funding.toString() },
      requestKey(s, "deposit"),
    );
    const d = result.details;
    ensure(
      result.status === "PENDING_DEPOSIT" &&
        result.agent_id === s.agent &&
        result.type === "deposit" &&
        result.correlation_id &&
        d.deposit_address &&
        d.expires_at &&
        matchesDeposit(d),
      "充值单或到账报价不符合入池预算，未转账。",
    );
    s.deposit = { address: address(d.deposit_address), expires: d.expires_at };
    s.operations.deposit = result.correlation_id;
    save(s);
  }
  console.log(
    "隐私充值地址已保存到 secrets/run.json，有效期至",
    s.deposit.expires,
    "尚未转账。",
  );
});

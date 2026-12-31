// Terms §7.1 抗时间/金额关联批量发薪调度引擎与 Agent 策略防火墙生成器
// 正面解决 NEAR Intents 官方文档 §7.1 指出的外链充提配对关联风险，并诚实披露公链出入金剩余隐私边界

import { BSC_ASSETS } from "./constants.js";

// 精确到账时每笔最多额外支出的 USDT，策略、报价和演示预算共用。
export const bridgeFeeLimitUsdt = 0.08;
// 已安装的第一版策略。资产限额与美元预算独立，不能随某次工资变化。
export const demoLimits = {
  perTransaction: 2.72,
  daily: 7,
  actionsPerHour: 3,
  budget: { daily_usd: "9", weekly_usd: "27", monthly_usd: "71" },
} as const;

export interface PayrollRecipientInput {
  label: string;
  address: `0x${string}`;
  amountUsdt: number; // 例如 2.13 USDT
  reference?: string;
}

export interface ScheduledPayoutItem {
  index: number;
  label: string;
  address: `0x${string}`;
  amountUsdt: number;
  amountAtomic: string;
  maxAmountInAtomic: string;
  reference: string;
  delaySeconds: number;
  etaOffsetLabel: string;
}

export interface CorrelationRiskAssessment {
  dispatchSpreadSeconds: number; // 计划首笔到末笔之间的秒数，不计初始等待和网络耗时
  totalPayoutUsdt: number;
  recommendedDepositUsdt: number;
  retainedBufferUsdt: number;
  estimatedBridgeFeesUsdt: number;
  findings: Array<{
    factor: string;
    naiveStatus: string;
    sealPayMitigation: string;
  }>;
  honestDisclosures: string[];
}

export interface PayrollExecutionPlan {
  batchId: string;
  items: ScheduledPayoutItem[];
  assessment: CorrelationRiskAssessment;
  recommendedAgentPolicy: {
    actions: ["withdraw"];
    assets: string[];
    frozen: false;
    owner_approval: false;
    limits: {
      daily: Record<string, string>;
      per_transaction: Record<string, string>;
    };
    max_actions_per_hour: number;
    confidential: true;
    budget: { daily_usd: string; weekly_usd: string; monthly_usd: string };
    destinations: {
      mode: "only";
      list: Array<{
        action: "withdraw";
        chain: "bsc";
        address: string;
        memo: null;
      }>;
    };
    timelock_ms: number;
  };
}

// 将 USDT 小数精确转换为 18 位原子整数字符串（BSC USDT 为 18 decimals）
export function usdtToAtomic18(amountUsdt: number): string {
  const scaled = Math.round(amountUsdt * 1_000_000);
  return (BigInt(scaled) * 10n ** 12n).toString();
}

// 生成抗关联批量发薪计划：
// 1. 资金一次性汇入 Private Shard 隐私池，额外保留非整数留存缓冲（打破进出总额 1:1 匹配）
// 2. 打乱发放顺序并注入随机时间抖动（打破同块/相近时间戳关联）
// 3. 每笔使用 Exact Output 精准发放到收款人独立 BSC 地址，生成各自独立的无付款人回执
export function buildAntiCorrelationPayrollPlan(
  recipients: PayrollRecipientInput[],
  options?: {
    batchId?: string;
    minDelaySec?: number;
    maxDelaySec?: number;
    bufferRatio?: number;
    preserveOrder?: boolean;
    // 只供浏览器演算自定义预算。实盘始终使用第一版固定策略。
    customPreview?: boolean;
  },
): PayrollExecutionPlan {
  // 禁用零金额、隐式舍入、重用地址和主网零地址。
  if (
    !recipients.length ||
    new Set(recipients.map((r) => r.address.toLowerCase())).size !==
      recipients.length ||
    recipients.some(
      (r) =>
        !/^0x[0-9a-f]{40}$/i.test(r.address) ||
        /^0x0{40}$/i.test(r.address) ||
        !(r.amountUsdt > 0 && r.amountUsdt <= 1000000) ||
        Number(r.amountUsdt.toFixed(6)) !== r.amountUsdt,
    )
  ) {
    throw new Error(
      "Use unique BSC addresses and positive amounts with up to six decimals.",
    );
  }
  const caps = recipients.map(
    (r) =>
      BigInt(usdtToAtomic18(r.amountUsdt)) +
      BigInt(usdtToAtomic18(bridgeFeeLimitUsdt)),
  );
  if (
    !options?.customPreview &&
    (caps.some((n) => n > BigInt(usdtToAtomic18(demoLimits.perTransaction))) ||
      caps.reduce((a, b) => a + b, 0n) >
        BigInt(usdtToAtomic18(demoLimits.daily)) ||
      caps.length > demoLimits.actionsPerHour)
  )
    throw new Error(
      "This demo allows up to 3 payouts per hour, 2.72 USDT each and 7 USDT per day including fees.",
    );
  const maximum = caps.reduce((a, b) => (a > b ? a : b));
  const sum = caps.reduce((a, b) => a + b, 0n);
  const usd = (sum + 10n ** 18n - 1n) / 10n ** 18n;
  const batchId = options?.batchId ?? `payroll-${Date.now().toString(36)}`;
  const minDelay = options?.minDelaySec ?? 45;
  const maxDelay = options?.maxDelaySec ?? 180;
  const bufferRatio = options?.bufferRatio ?? 0.27; // 默认多存 ~27% 非整额留池缓冲

  if (
    !Number.isSafeInteger(minDelay) ||
    !Number.isSafeInteger(maxDelay) ||
    minDelay < 1 ||
    maxDelay < minDelay ||
    !(bufferRatio >= 0 && bufferRatio <= 1)
  )
    throw new Error("Invalid schedule");
  const random = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
  const totalPayoutUsdt = Number(
    recipients.reduce((acc, r) => acc + r.amountUsdt, 0).toFixed(6),
  );
  const estimatedBridgeFeesUsdt = Number(
    (recipients.length * bridgeFeeLimitUsdt).toFixed(4),
  );
  // 预留固定尾数和最低缓冲，实际费用以出金前的报价为准。
  const retainedBufferUsdt = Number(
    Math.max(1.37, totalPayoutUsdt * bufferRatio + 0.13).toFixed(2),
  );
  const recommendedDepositUsdt = Number(
    (totalPayoutUsdt + estimatedBridgeFeesUsdt + retainedBufferUsdt).toFixed(2),
  );

  // Fisher-Yates 洗牌打乱原名单顺序
  const shuffled = [...recipients];
  if (!options?.preserveOrder)
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

  let cumulativeDelay = 0;
  const items: ScheduledPayoutItem[] = shuffled.map((r, i) => {
    const jitter = Math.floor(minDelay + random() * (maxDelay - minDelay + 1));
    cumulativeDelay += jitter;
    const amountAtomic = usdtToAtomic18(r.amountUsdt);
    // 精确出金按固定桥费上限保护，实际费用以预报价为准。
    const maxAmountInAtomic = usdtToAtomic18(r.amountUsdt + bridgeFeeLimitUsdt);
    const ref = r.reference ?? `sp-${crypto.randomUUID()}`;
    return {
      index: i + 1,
      label: r.label,
      address: r.address.toLowerCase() as `0x${string}`,
      amountUsdt: r.amountUsdt,
      amountAtomic,
      maxAmountInAtomic,
      reference: ref,
      delaySeconds: cumulativeDelay,
      etaOffsetLabel: `+${cumulativeDelay}s`,
    };
  });

  // 仅报告可从计划复算的时间跨度，不将启发式规则换算成匿名概率。
  const dispatchSpreadSeconds = cumulativeDelay - items[0].delaySeconds;
  const assessment: CorrelationRiskAssessment = {
    dispatchSpreadSeconds,
    totalPayoutUsdt,
    recommendedDepositUsdt,
    retainedBufferUsdt,
    estimatedBridgeFeesUsdt,
    findings: [
      {
        factor: "Amounts · §7.1",
        naiveStatus:
          "Funding each transfer separately can reveal matching amounts.",
        sealPayMitigation: `One deposit of ${recommendedDepositUsdt} USDT covers the batch and leaves a planned buffer of ${retainedBufferUsdt} USDT.`,
      },
      {
        factor: "Timing · §7.1",
        naiveStatus: "Closely spaced transfers can suggest a common batch.",
        sealPayMitigation: `The first and last scheduled payouts are ${dispatchSpreadSeconds} seconds apart. Network processing can change arrival times.`,
      },
      {
        factor: "What a payee sees",
        naiveStatus:
          "A direct treasury transfer can reveal the sender’s other transfers.",
        sealPayMitigation:
          "Each recipient can receive a separate receipt without a payer address or a list of coworkers.",
      },
      {
        factor: "Agent permissions",
        naiveStatus: "A compromised treasury key can expose the entire wallet.",
        sealPayMitigation:
          "The proposed grant limits withdrawals to listed addresses and caps spending. Only the operator can install a policy.",
      },
    ],
    honestDisclosures: [
      "BSC shows recipients, transfer amounts and timestamps. Shared senders and published receipts can link payments.",
      "The private shard relies on permissioned infrastructure. Operators may have access and compliance obligations.",
      "A retained balance is exposed to the experimental service. Random delays cannot guarantee anonymity.",
    ],
  };

  return {
    batchId,
    items,
    assessment,
    recommendedAgentPolicy: {
      // 只放行白名单中的 USDT 提现，不允许兑换或任意转账。
      actions: ["withdraw"],
      frozen: false,
      owner_approval: false,
      assets: [BSC_ASSETS.USDT.assetId],
      limits: {
        per_transaction: {
          [BSC_ASSETS.USDT.assetId]: options?.customPreview
            ? maximum.toString()
            : usdtToAtomic18(demoLimits.perTransaction),
        },
        daily: {
          [BSC_ASSETS.USDT.assetId]: options?.customPreview
            ? sum.toString()
            : usdtToAtomic18(demoLimits.daily),
        },
      },
      max_actions_per_hour: options?.customPreview
        ? caps.length
        : demoLimits.actionsPerHour,
      confidential: true,
      budget: options?.customPreview
        ? {
            daily_usd: String(usd + 1n),
            weekly_usd: String((usd + 1n) * 3n),
            monthly_usd: String((usd + 1n) * 8n),
          }
        : { ...demoLimits.budget },
      destinations: {
        mode: "only",
        // 排程可以乱序，签署策略的地址顺序必须固定。
        list: [...items]
          .sort((a, b) =>
            a.address < b.address ? -1 : a.address > b.address ? 1 : 0,
          )
          .map((item) => ({
            action: "withdraw",
            chain: "bsc",
            address: item.address,
            memo: null,
          })),
      },
      timelock_ms: 0,
    },
  };
}

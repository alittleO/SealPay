// 实盘恢复点与准入检查。默认预览不加载环境文件，不进行网络写操作。
import { spawnSync } from "node:child_process";
import {
  closeSync,
  openSync,
  ftruncateSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import {
  BscGasError,
  buildAntiCorrelationPayrollPlan,
  verifyNearAgentTeeLive,
  type NearPaymentReceiptRaw,
  type ScheduledPayoutItem,
} from "@sealpay/core";
import {
  AgentApiError,
  pinnedAgentTransport,
  createAgentApi,
  createIdempotencyKey,
  matchesPolicy,
  type AgentApi,
} from "@sealpay/core/node";

import { payouts, plan } from "./budget.js";
export { asset, funding, plan } from "./budget.js";
export type Payment = {
  receipt: NearPaymentReceiptRaw;
  proof: Hex[];
  checkpoint: { payload: string; signature: string };
  tx: Hex;
};
export type State = {
  recipients: Address[];
  keys: Record<string, string>;
  operations: Record<string, string>;
  ownerSecret?: string;
  ownerId?: string;
  credential?: { token: string; commitment: string };
  expires?: string;
  agent?: string;
  grant?: string;
  accepted?: string;
  signed?: string;
  notice?: string;
  deposit?: { address: Address; expires: string };
  available?: string;
  contracts?: {
    vault: Address;
    lightClient: Address;
    vaultTx: Hex;
    lightClientTx: Hex;
  };
  sender?: Address;
  // 钱包弹窗发出前落盘。网络中断时锁定原调用，只能用同一笔交易继续。
  unlockNonce?: number;
  walletRequest?: {
    name: string;
    nonce: number;
    digest: Hex;
    gas: string;
    price: string;
  };
  walletHistory?: Record<string, NonNullable<State["walletRequest"]>>;
  reverted?: Hex[];
  archived?: {
    name: string;
    id: string;
    key: string;
    // 仅余额取回的终态归档带此标记，绝不能当成换键重试记录。
    returnStatus?: "SUCCESS" | "REFUNDED" | "FAILED";
  }[];
  invoiceTerms?: string;
  invoiceTermsHash?: Hex;
  retries?: Record<string, number>;
  requestDigests?: Record<string, string>;
  hashes: Record<string, Hex>;
  invoiceId?: string;
  items?: ScheduledPayoutItem[];
  returns?: Record<string, { amount: string; max: string; reference: string }>;
  payments: Record<string, Payment>;
};
const path = "secrets/run.json";
export function save(state: State) {
  // 原子替换并限制权限，禁止直接打印状态对象。
  const temp = path + "." + process.pid;
  writeFileSync(temp, JSON.stringify(state, null, 2), {
    mode: 0o600,
    flush: true,
  });
  renameSync(temp, path);
}
export function requestKey(state: State, name: string, persist = save) {
  if (!state.keys[name]) {
    state.keys[name] = createIdempotencyKey();
    persist(state);
  }
  return { idempotencyKey: state.keys[name] };
}
// 签名页只展示预设检查码。异常正文、节点地址和请求对象不得进入页面。
export type CheckCode =
  | "MERCHANT_BNB_LOW"
  | "PAYER_USDT_LOW"
  | "WRONG_CHAIN"
  | "GAS_ESTIMATE_FAILED"
  | "GAS_LIMIT_EXCEEDED"
  | "NONCE_BUSY"
  | "ORDER_INVALID"
  | "GRANT_INVALID"
  | "GRANT_LIFETIME"
  | "POLICY_INVALID"
  | "QUOTE_OVER_CAP"
  | "QUOTE_HIGH_FEE"
  | "QUOTE_WARNING"
  | "QUOTE_INVALID"
  | "APPROVAL_REQUIRED"
  | "REQUEST_CHANGED"
  | "ROUTE_UNAVAILABLE"
  | "QUOTE_UNAVAILABLE"
  | "NONCE_UNSAFE"
  | "TX_NOT_INDEXED"
  | "RPC_UNAVAILABLE"
  | "POLICY_UNAVAILABLE"
  | "GRANT_UNAVAILABLE"
  | "ORDER_UNAVAILABLE";
export class Stop extends Error {
  constructor(
    message: string,
    readonly code?: CheckCode,
  ) {
    super(message);
  }
}
// 只输出受限标识符，排除请求体、令牌、签名、完整 URL 和服务端任意文本。
export function publicLabel(
  v: unknown,
  pattern = /^[a-zA-Z][a-zA-Z0-9_]{0,55}$/,
) {
  return typeof v === "string" &&
    pattern.test(v) &&
    !/ng[st]_|eyJ|[a-f0-9]{48}|secret|private.?key|grant.?token|bearer|^sk[_-]/i.test(
      v,
    )
    ? v
    : undefined;
}
export function diagnostic(err: unknown) {
  const name = err instanceof Error ? publicLabel(err.name) : undefined;
  if (!(err instanceof AgentApiError)) return { name: name ?? "UnknownError" };
  return {
    name,
    status: err.status,
    code: publicLabel(err.code),
    layer: publicLabel(err.layer),
    retryable: err.retryable,
    requestId: publicLabel(err.requestId, /^[\w.-]{1,80}$/),
    availableAt: publicLabel(err.availableAt, /^[0-9T:.Z+-]{15,36}$/),
    pointer: err.errors
      .map((e) => publicLabel(e.source?.pointer, /^\/[\w~/.-]{1,96}$/))
      .filter(Boolean),
  };
}

export function expiredCreation(code: string | null) {
  return code === "onboarding_expired" || code === "intent_expired";
}

// 中途断开时先查原操作，已提交、待定和已成功的签名都不能再次提交。
export async function resumeCreation(api: AgentApi, s: State) {
  const id = s.operations.create;
  ensure(id && s.agent && s.accepted, "缺少创建操作的确认记录。");
  const previous = await api.getStatus(id);
  ensure(
    previous.type === "agent_create" &&
      previous.correlation_id === id &&
      previous.agent_id === s.agent,
    "原操作与代理不匹配。",
  );
  if (previous.status === "SUCCESS") return previous;
  if (previous.status === "FAILED" && expiredCreation(previous.failure_code))
    throw new Stop("原创建请求已过期，禁止重用签名，请先重新预审。");
  if (previous.status === "PENDING_SIGNATURE") {
    ensure(s.signed, "缺少原签名，未重新生成。");
    await api.submitIntent({
      type: "agent_create",
      correlation_id: id,
      signed_data: JSON.parse(s.signed),
    });
  }
  return waitForSuccess(api, id);
}
export function ensure(ok: unknown, msg: string, code?: CheckCode): asserts ok {
  if (!ok) throw new Stop(msg, code);
}

// 不把请求异常的任意文本当作拒绝原因。可识别的服务端错误留给专用映射。
export async function checked<T>(
  action: () => Promise<T>,
  code: CheckCode,
): Promise<T> {
  try {
    return await action();
  } catch (err) {
    if (
      err instanceof Stop ||
      err instanceof BscGasError ||
      err instanceof AgentApiError
    )
      throw err;
    throw new Stop("检查未完成，错误码 " + code, code);
  }
}
export function required(name: string) {
  const value = process.env[name]?.trim();
  ensure(value, "请先在 .env.local 配置 " + name);
  return value;
}
export function address(value: string) {
  ensure(
    isAddress(value) && value.toLowerCase() !== zeroAddress,
    "BSC 地址无效",
  );
  return getAddress(value);
}
export function policyFor(recipients: Address[]) {
  return buildAntiCorrelationPayrollPlan(
    recipients.map((address, i) => ({
      address,
      label: String(i),
      amountUsdt: payouts[i],
    })),
  ).recommendedAgentPolicy;
}
export async function checkPolicy(api: AgentApi, state: State) {
  const agent = state.agent;
  ensure(agent, "请先建立 Agent", "POLICY_INVALID");
  const view = await checked(() => api.getPolicy(agent), "POLICY_UNAVAILABLE");
  ensure(
    view.status === "APPLIED" &&
      view.revision === 1 &&
      view.provider_policy_synced &&
      matchesPolicy(view.policy, policyFor(state.recipients)),
    "策略未同步或与本地白名单不一致，已停止。",
    "POLICY_INVALID",
  );
}
export async function waitForSuccess(
  api: AgentApi,
  id: string,
  pause: (ms: number) => Promise<unknown> = sleep,
) {
  for (let i = 0; i < 60; i++) {
    const op = await api.getStatus(id, { waitMs: 15000 });
    if (op.status === "SUCCESS") return op;
    ensure(
      ["PROCESSING", "QUEUED", "PENDING_DEPOSIT", "UNCERTAIN"].includes(
        op.status,
      ),
      "操作暂停，保留原幂等键并核查状态 " +
        (publicLabel(op.status) ?? "UNKNOWN") +
        (op.failure_code
          ? "，failure_code=" + (publicLabel(op.failure_code) ?? "REDACTED")
          : ""),
    );
    await pause(1200);
  }
  throw new Stop("等待超时，保留原进度后可继续查询。");
}
export async function run(
  stage: string,
  work: (s: State, api: AgentApi) => Promise<void>,
) {
  console.log(
    stage,
    stage === "return" || stage === "retry"
      ? "独立恢复流程，默认不执行。"
      : stage === "deploy"
        ? "只部署两个合约，转出 0 USDT，按 BSC 实时报价支付 Gas（最高 0.1 Gwei）。"
        : plan,
  );
  if (!process.argv.includes("--live")) {
    console.log(
      "仅预览。实盘须先逐项确认收款地址、Gas、主网风险和证据公开范围。",
    );
    return;
  }
  const lock = "secrets/run.lock";
  let fd: number | undefined;
  try {
    process.umask(0o077);
    process.loadEnvFile(".env.local");
    ensure(
      process.env.SEALPAY_APPROVAL === stage,
      "未收到本阶段的主网执行确认。",
    );
    const recipients = [
      "DEMO_MERCHANT_ADDRESS",
      "DEMO_PAYEE_1_ADDRESS",
      "DEMO_PAYEE_2_ADDRESS",
    ].map((k) => address(required(k)));
    ensure(new Set(recipients).size === 3, "必须使用三个独立地址。");
    mkdirSync("secrets", { recursive: true, mode: 0o700 });
    chmodSync("secrets", 0o700);
    // 在 Linux 上由内核持有互斥锁。意外退出后自动释放，不删除可能已被他人加锁的文件。
    fd = openSync(lock, "a+", 0o600);
    const result = spawnSync("flock", ["-n", "3"], {
      stdio: ["ignore", "ignore", "ignore", fd],
    });
    ensure(result.status === 0, "运行锁占用或无法取得互斥锁。");
    ftruncateSync(fd);
    writeFileSync(fd, String(process.pid));
    const state: State = existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8"))
      : { recipients, keys: {}, operations: {}, hashes: {}, payments: {} };
    ensure(
      JSON.stringify(recipients) === JSON.stringify(state.recipients),
      "禁止中途更改收款人。",
    );
    const report = await verifyNearAgentTeeLive();
    ensure(report.allCoreChecksPassed, "实时可信执行环境校验未通过。");
    await pinnedAgentTransport(report, (fetch) =>
      work(
        state,
        createAgentApi({ apiKey: required("NEAR_AGENT_API_KEY"), fetch }),
      ),
    );
  } catch (err) {
    // SDK 和 RPC 异常可能含请求体、签名或 URL，只输出可公开的错误码。
    console.error(
      err instanceof Stop
        ? err.message
        : err instanceof BscGasError
          ? "BSC 网络或 Gas 单价不符合要求，已停止。"
          : diagnostic(err),
    );
    process.exitCode = 1;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

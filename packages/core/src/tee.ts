// NEAR Intents Agent API Intel TDX + dstack 远程证明验证模块
// 支持剥离 dstack 4 字节 SCALE 封装壳提取标准 4,935B Intel TDX DCAP v4 Quote，并绑定 signing_address / tls_cert_fingerprint / nonce

import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { AGENT_API_BASE_URL } from "./constants.js";
import {
  base64ToBytes,
  randomHex32,
  fetchAndVerifyWitnessCheckpoint,
  type WitnessCheckpointData,
} from "./receipt.js";

import { publicRead } from "./public-read.js";

const encoder = new TextEncoder();

export interface TeeInfoResponse {
  app_id: string;
  app_name: string;
  instance_id: string;
  compose_hash: string;
  os_image_hash: string;
  mr_aggregated: string;
  app_compose: string;
}

export interface TeeAttestationResponse {
  signing_address: string;
  signing_algo: string;
  tls_cert_fingerprint: string;
  request_nonce: string;
  report_data: string;
  attestation: string;
  log_key: string;
  notary_key: string;
  witness_identity?: {
    payload: string;
    signature: string;
  };
}

export interface UnwrappedTdxQuote {
  rawQuote: Uint8Array;
  version: number;
  teeTypeHex: string;
  quoteLength: number;
  reportDataHex: string;
  mrtdHex: string;
  rtmr0Hex: string;
  rtmr1Hex: string;
  rtmr2Hex: string;
  rtmr3Hex: string;
}

export interface TeeVerificationCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface TeeVerificationReport {
  timestamp: string;
  nonceHex: string;
  appId: string;
  composeHash: string;
  tlsCertFingerprint: string;
  signingAddress: string;
  quoteLength: number;
  mrtdHex: string;
  rtmr3Hex: string;
  allCoreChecksPassed: boolean;
  dcapHardwareCheck: {
    executed: boolean;
    passed: boolean;
    tcbStatus?: string;
    advisoryIds?: string[];
    detail: string;
  };
  witnessCheckpoint?: WitnessCheckpointData;
  checks: TeeVerificationCheck[];
}

// 剥离 dstack Parity SCALE 封装壳，提取标准 Intel TDX DCAP Quote v4
// 实测结构：raw[0]=0x00, raw[1]=0x01, raw[2..4]=SCALE compact(8000), raw[4..8004]=TDX Quote 缓冲区
export function unwrapDstackTdxQuote(
  attestationHex: string,
): UnwrappedTdxQuote {
  const cleanHex = attestationHex.startsWith("0x")
    ? attestationHex.slice(2)
    : attestationHex;
  const raw = hexToBytes(cleanHex);
  if (raw.length < 640) {
    throw new Error(`Attestation blob too short: ${raw.length} bytes`);
  }

  // 检查 4 字节 SCALE 前缀后的 Intel TDX v4 魔数：04 00 02 00 81 00 00 00
  let offset = 0;
  if (
    raw[4] === 0x04 &&
    raw[5] === 0x00 &&
    raw[6] === 0x02 &&
    raw[7] === 0x00 &&
    raw[8] === 0x81 &&
    raw[9] === 0x00
  ) {
    offset = 4;
  } else if (
    raw[0] === 0x04 &&
    raw[1] === 0x00 &&
    raw[2] === 0x02 &&
    raw[3] === 0x00 &&
    raw[4] === 0x81 &&
    raw[5] === 0x00
  ) {
    offset = 0;
  } else {
    throw new Error(
      "Intel TDX DCAP Quote v4 header magic (04000200 81000000) not found",
    );
  }

  const view = new DataView(
    raw.buffer,
    raw.byteOffset + offset,
    raw.byteLength - offset,
  );
  const version = view.getUint16(0, true);
  const teeType = view.getUint32(4, true);
  // Header 48B + TD Report 1.0 Body 584B = 632B，紧接 4B signature_data_size (LE)
  const sigLen = view.getUint32(632, true);
  const totalQuoteLen = 636 + sigLen;
  if (offset + totalQuoteLen > raw.length) {
    throw new Error(
      `Declared TDX quote length ${totalQuoteLen} exceeds buffer ${raw.length - offset}`,
    );
  }

  const rawQuote = raw.subarray(offset, offset + totalQuoteLen);
  // TD Report 1.0 内部偏移（相对于 rawQuote[48]）：
  // mrtd: +136..+184 (48B), rtmr0: +328..+376, rtmr1: +376..+424, rtmr2: +424..+472, rtmr3: +472..+520, reportdata: +520..+584
  return {
    rawQuote,
    version,
    teeTypeHex: `0x${teeType.toString(16).padStart(8, "0")}`,
    quoteLength: rawQuote.length,
    mrtdHex: bytesToHex(rawQuote.subarray(48 + 136, 48 + 184)),
    rtmr0Hex: bytesToHex(rawQuote.subarray(48 + 328, 48 + 376)),
    rtmr1Hex: bytesToHex(rawQuote.subarray(48 + 376, 48 + 424)),
    rtmr2Hex: bytesToHex(rawQuote.subarray(48 + 424, 48 + 472)),
    rtmr3Hex: bytesToHex(rawQuote.subarray(48 + 472, 48 + 520)),
    reportDataHex: bytesToHex(rawQuote.subarray(568, 632)),
  };
}

// 实时拉取并执行端到端 Intel TDX 远程证明与 Compose/Nonce/Witness 绑定核验
// DCAP 库没有可传入的 AbortSignal，限制调用方等待时间并清除定时器。
export async function collateralDeadline<T>(
  task: Promise<T>,
  ms = 15000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Intel DCAP collateral timeout")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyNearAgentTeeLive(options?: {
  apiBaseUrl?: string;
  nonceHex?: string;
  verifyDcapChain?: boolean;
  pccsUrl?: string;
}): Promise<TeeVerificationReport> {
  const apiBase = (options?.apiBaseUrl ?? AGENT_API_BASE_URL).replace(
    /\/$/,
    "",
  );
  const nonceHex = options?.nonceHex ?? randomHex32();
  const checks: TeeVerificationCheck[] = [];

  const [infoResp, attResp] = await Promise.all([
    publicRead(`${apiBase}/tee/info`),
    publicRead(`${apiBase}/tee/attestation?nonce=${nonceHex}`),
  ]);
  if (!infoResp.ok)
    throw new Error(`GET /tee/info failed: HTTP ${infoResp.status}`);
  if (!attResp.ok)
    throw new Error(`GET /tee/attestation failed: HTTP ${attResp.status}`);

  const info = (await infoResp.json()) as TeeInfoResponse;
  const att = (await attResp.json()) as TeeAttestationResponse;

  // 1. 验证 SHA256(app_compose) === compose_hash
  const computedComposeHash = bytesToHex(
    sha256(encoder.encode(info.app_compose)),
  );
  const composeMatch =
    computedComposeHash.toLowerCase() === info.compose_hash.toLowerCase();
  checks.push({
    id: "compose-hash",
    label: "App Compose Integrity",
    passed: composeMatch,
    detail: composeMatch
      ? `SHA256(app_compose) matches compose_hash (${info.compose_hash.slice(0, 16)}...)`
      : `Mismatch: computed ${computedComposeHash} vs ${info.compose_hash}`,
  });

  // 2. 检查安全部署策略（key_provider === kms 且 gateway_enabled === false）
  const composeJson = JSON.parse(info.app_compose) as {
    key_provider?: string;
    gateway_enabled?: boolean;
    docker_compose_file?: string;
  };
  const hardenedRuntime =
    composeJson.key_provider === "kms" && composeJson.gateway_enabled === false;
  checks.push({
    id: "hardened-compose",
    label: "Hardened KMS & No-Gateway Policy",
    passed: hardenedRuntime,
    detail: `key_provider=${composeJson.key_provider ?? "unknown"}, gateway_enabled=${String(composeJson.gateway_enabled)}`,
  });

  // 3. 验证 fresh nonce 回显
  const nonceMatch = att.request_nonce.toLowerCase() === nonceHex.toLowerCase();
  checks.push({
    id: "nonce-freshness",
    label: "Fresh Challenge Nonce Echo",
    passed: nonceMatch,
    detail: nonceMatch
      ? `Fresh 32B nonce matched (${nonceHex.slice(0, 16)}...)`
      : "Nonce mismatch",
  });

  // 4. 验证 report_data 双绑定：SHA256(signing_address || tls_cert_fingerprint) || request_nonce
  const bindingInput = new Uint8Array([
    ...hexToBytes(att.signing_address),
    ...hexToBytes(att.tls_cert_fingerprint),
  ]);
  const expectedReportData = `${bytesToHex(sha256(bindingInput))}${att.request_nonce.toLowerCase()}`;
  // 日志与公证密钥以 note 格式编码，去掉类型字节后拼接成被证明的地址。
  const signingKeys = [att.log_key, att.notary_key].map((key) =>
    bytesToHex(base64ToBytes(key.split("+").slice(2).join("+")).subarray(1)),
  );
  const reportDataMatch =
    signingKeys.every((key) => key.length === 64) &&
    signingKeys.join("") === att.signing_address &&
    expectedReportData === att.report_data.toLowerCase();
  checks.push({
    id: "report-data-binding",
    label: "Key + TLS SPKI + Nonce Report Data Binding",
    passed: reportDataMatch,
    detail: reportDataMatch
      ? `SHA256(signing_address || tls_cert_fingerprint) || nonce == report_data`
      : "report_data mismatch",
  });

  // 5. 剥离 dstack SCALE 封装壳，核验 Intel TDX v4 Quote 内部 report_data 一致性
  const unwrapped = unwrapDstackTdxQuote(att.attestation);
  const quoteReportMatch =
    unwrapped.teeTypeHex === "0x00000081" &&
    unwrapped.reportDataHex.toLowerCase() === att.report_data.toLowerCase();
  checks.push({
    id: "tdx-quote-reportdata",
    label: "Intel TDX v4 Quote Body Binding",
    passed: quoteReportMatch,
    detail: `Unwrapped ${unwrapped.quoteLength}B Intel TDX v${unwrapped.version} quote (${unwrapped.teeTypeHex}); report_data match=${quoteReportMatch}`,
  });

  // 6. 身份声明与检查点属于不同的签名消息。独立查询同一随机挑战的检查点，按固定公钥验证。
  let witnessCheckpoint: WitnessCheckpointData | undefined;
  try {
    witnessCheckpoint = await fetchAndVerifyWitnessCheckpoint(
      apiBase,
      nonceHex,
    );
    checks.push({
      id: "witness-checkpoint",
      label: "Pinned Witness Ed25519 Checkpoint",
      passed: witnessCheckpoint.signatureVerified,
      detail: `treeSize=${witnessCheckpoint.treeSize} root=${witnessCheckpoint.rootHashHex}`,
    });
  } catch (err) {
    checks.push({
      id: "witness-checkpoint",
      label: "Pinned Witness Ed25519 Checkpoint",
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 7. 可选执行完整 Intel PCCS / Phala DCAP 硬件证书链验签（@phala/dcap-qvl）
  let dcapHardwareCheck: TeeVerificationReport["dcapHardwareCheck"] = {
    executed: false,
    passed: false,
    detail: "Skipped by caller",
  };
  if (options?.verifyDcapChain !== false) {
    try {
      const dcap = await import("@phala/dcap-qvl");
      const pccs = options?.pccsUrl ?? dcap.PHALA_PCCS_URL;
      const collateral = await collateralDeadline(
        dcap.getCollateral(pccs, unwrapped.rawQuote),
      );
      const verified = dcap.verify(
        unwrapped.rawQuote,
        collateral,
        Math.floor(Date.now() / 1000),
      );
      const ok =
        verified.status === "UpToDate" && verified.advisory_ids.length === 0;
      dcapHardwareCheck = {
        executed: true,
        passed: ok,
        tcbStatus: verified.status,
        advisoryIds: verified.advisory_ids,
        detail: `Intel PCK Root CA chain verified via PCCS: status=${verified.status}, advisories=${verified.advisory_ids.length}`,
      };
      checks.push({
        id: "intel-dcap-pck",
        label: "Intel TDX DCAP Hardware PCK Chain",
        passed: ok,
        detail: dcapHardwareCheck.detail,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      dcapHardwareCheck = {
        executed: true,
        passed: false,
        detail: `PCCS fetch or verification failed (${msg}).`,
      };
    }
  }

  // 证书链不可用时也记录失败，避免把少一项的报告显示为全绿。
  if (!checks.some((c) => c.id === "intel-dcap-pck")) {
    checks.push({
      id: "intel-dcap-pck",
      label: "Intel TDX DCAP Hardware PCK Chain",
      passed: false,
      detail: dcapHardwareCheck.detail,
    });
  }
  const allCoreChecksPassed =
    checks.length === 7 && checks.every((c) => c.passed);

  return {
    timestamp: new Date().toISOString(),
    nonceHex,
    appId: info.app_id,
    composeHash: info.compose_hash,
    tlsCertFingerprint: att.tls_cert_fingerprint,
    signingAddress: att.signing_address,
    quoteLength: unwrapped.quoteLength,
    mrtdHex: unwrapped.mrtdHex,
    rtmr3Hex: unwrapped.rtmr3Hex,
    allCoreChecksPassed,
    dcapHardwareCheck,
    witnessCheckpoint,
    checks,
  };
}

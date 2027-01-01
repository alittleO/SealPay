// 单笔证明只依赖文件内容和内置的 Witness 公钥。这里不读站点归档，也不发网络请求。
import {
  BSC_ASSETS,
  computeInclusionRootLocal,
  parseAndHashAuditOpening,
  verifyWitnessEnvelope,
  type NearPaymentReceiptRaw,
  type VerifiedReceiptBundle,
} from "@sealpay/core";
import { isAddress, isHash, toHex, type Hex } from "viem";

export type Payment = {
  receipt: NearPaymentReceiptRaw;
  proof: Hex[];
  checkpoint: { payload: string; signature: string };
  tx: Hex;
};
export type ProofBundle = {
  invoiceId?: string;
  receipt: Payment["receipt"];
  checkpoint: Payment["checkpoint"];
  inclusionProof: Hex[];
  bscTx: Hex;
  nearTx?: string;
};
export type ProofResult = Pick<
  VerifiedReceiptBundle,
  "checkpoint" | "terms" | "solidityProof"
>;
export const bundleLimit = 128 * 1024;

// 明确列出公开字段，避免把归档对象中的其他交易、运行参数或扩展字段带出。
export function bundleFor(
  payment: Payment,
  invoiceId?: string,
  nearTx?: string,
): ProofBundle {
  const { version, origin, leaf_index, opening, terms } = payment.receipt;
  const { payload, signature } = payment.checkpoint;
  return {
    invoiceId,
    receipt: { version, origin, leaf_index, opening, terms },
    checkpoint: { payload, signature },
    inclusionProof: payment.proof,
    bscTx: payment.tx,
    nearTx,
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function isBundleInput(value: unknown) {
  return (
    object(value) &&
    ["inclusionProof", "checkpoint", "bscTx", "invoiceId", "nearTx"].some(
      (k) => k in value,
    )
  );
}

export function inspectBundle(input: unknown) {
  if (!object(input)) throw new Error("Expected a proof bundle.");
  const {
    receipt: r,
    checkpoint: c,
    bscTx,
    nearTx,
    invoiceId,
    inclusionProof,
  } = input;
  if (
    !object(r) ||
    !object(c) ||
    r.version !== 1 ||
    typeof r.origin !== "string" ||
    typeof r.leaf_index !== "string" ||
    !/^(0|[1-9]\d{0,19})$/.test(r.leaf_index) ||
    typeof r.opening !== "string" ||
    typeof r.terms !== "string" ||
    typeof c.payload !== "string" ||
    typeof c.signature !== "string" ||
    !/^[A-Za-z0-9+/]{85}[AQgw]==$/.test(c.signature) ||
    !Array.isArray(inclusionProof) ||
    inclusionProof.length > 64 ||
    !inclusionProof.every((h) => typeof h === "string" && isHash(h)) ||
    typeof bscTx !== "string" ||
    !isHash(bscTx) ||
    (invoiceId !== undefined &&
      (typeof invoiceId !== "string" ||
        !/^[1-9]\d{0,77}$/.test(invoiceId) ||
        BigInt(invoiceId) >= 2n ** 256n)) ||
    (nearTx !== undefined &&
      (typeof nearTx !== "string" ||
        !/^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(nearTx)))
  )
    throw new Error("Invalid proof bundle format.");

  const checkpoint = verifyWitnessEnvelope(c.payload, c.signature);
  const leafIndex = BigInt(r.leaf_index);
  const { parsed, leafHash } = parseAndHashAuditOpening(r.opening, r.terms);
  if (
    r.origin !== checkpoint.origin ||
    leafIndex >= checkpoint.treeSize ||
    computeInclusionRootLocal(
      leafIndex,
      checkpoint.treeSize,
      leafHash,
      inclusionProof,
    ) !== checkpoint.rootHashHex
  )
    throw new Error("Receipt is not included in the signed tree.");

  // 目标链哈希必须来自已经验真的条款。NEAR 浏览器索引仅供导航，不作为签名证据。
  const terms: ProofResult["terms"] = JSON.parse(r.terms);
  if (
    !object(terms) ||
    terms.destination_tx_hash !== bscTx ||
    terms.type !== "withdraw" ||
    terms.chain !== "bsc" ||
    terms.asset !== BSC_ASSETS.USDT.assetId ||
    terms.confidential !== true ||
    typeof terms.recipient !== "string" ||
    !isAddress(terms.recipient) ||
    typeof terms.amount_out !== "string" ||
    !/^[1-9]\d*$/.test(terms.amount_out)
  )
    throw new Error("BSC transfer or hash does not match the signed terms.");
  const solidityProof = {
    treeSize: checkpoint.treeSize,
    leafIndex,
    inclusionProof,
    createdAt: parsed.createdAt,
    correlationId: parsed.resourceId,
    saltBase64: parsed.salt,
    termsBytes: toHex(r.terms),
  };
  return { checkpoint, terms, solidityProof, bscTx, invoiceId };
}

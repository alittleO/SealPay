// Witnessed Transparency Log 验签、RFC 6962 瓦片包含证明组装与 Solidity ReceiptProof 编码器
// 100% 兼容浏览器与 Node 24（仅使用 WebCrypto / @noble 纯 JS 密码学原语）

import { ed25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import {
  AGENT_API_BASE_URL,
  LOG_BASE_URL,
  NEAR_LOG_ORIGIN,
  NEAR_WITNESS_DOMAIN,
  NEAR_WITNESS_PUBLIC_KEY_HEX,
} from "./constants.js";

import { publicRead } from "./public-read.js";

const encoder = new TextEncoder();

export interface WitnessCheckpointData {
  nonceHex: string;
  origin: string;
  treeSize: bigint;
  rootHashHex: `0x${string}`;
  rootHashBase64: string;
  sigR: `0x${string}`;
  sigS: `0x${string}`;
  rawPayload: string;
  rawSignatureBase64: string;
  signatureVerified: boolean;
}

export interface NearPaymentReceiptRaw {
  version: 1;
  origin: string;
  leaf_index: string;
  opening: string;
  terms: string;
}

export interface ParsedAuditOpening {
  action: string;
  createdAt: string;
  evidenceHash: string;
  resourceId: string;
  salt: string;
}

export interface SolidityReceiptProof {
  treeSize: bigint;
  leafIndex: bigint;
  inclusionProof: `0x${string}`[];
  createdAt: string;
  correlationId: string;
  saltBase64: string;
  termsBytes: `0x${string}`;
}

export interface VerifiedReceiptBundle {
  checkpoint: WitnessCheckpointData;
  opening: ParsedAuditOpening;
  terms: Record<string, string | boolean>;
  leafHashHex: `0x${string}`;
  commitmentHex: `0x${string}`;
  computedRootHex: `0x${string}`;
  merkleVerified: boolean;
  solidityProof: SolidityReceiptProof;
}

// 浏览器与 Node 通用 Base64 编解码工具
export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

export function randomHex32(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

// 拉取并严格验证 NEAR Agent API Witness 签发的 Checkpoint Envelope
export async function fetchAndVerifyWitnessCheckpoint(
  apiBaseUrl: string = AGENT_API_BASE_URL,
  nonceHex: string = randomHex32(),
): Promise<WitnessCheckpointData> {
  const url = `${apiBaseUrl.replace(/\/$/, "")}/tee/witness?nonce=${nonceHex}`;
  const resp = await publicRead(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch witness checkpoint: HTTP ${resp.status}`);
  }
  const envelope = (await resp.json()) as {
    payload: string;
    signature: string;
  };
  return verifyWitnessEnvelope(envelope.payload, envelope.signature, nonceHex);
}

// 离线严格验签 Witness Envelope（匹配 SDK checkpoint-witness.ts 与 NearLogLightClient.sol）
export function verifyWitnessEnvelope(
  payload: string,
  signatureBase64: string,
  expectedNonceHex?: string,
): WitnessCheckpointData {
  const sigBytes = base64ToBytes(signatureBase64);
  if (sigBytes.length !== 64) {
    throw new Error(`Invalid witness signature length: ${sigBytes.length}`);
  }

  const signingInput = encoder.encode(`${NEAR_WITNESS_DOMAIN}${payload}`);
  const pubKey = hexToBytes(NEAR_WITNESS_PUBLIC_KEY_HEX);
  const signatureVerified = ed25519.verify(sigBytes, signingInput, pubKey, {
    zip215: false,
  });
  if (!signatureVerified) {
    throw new Error("Witness Ed25519 signature verification failed");
  }

  const parsed = JSON.parse(payload) as { nonce: string; checkpoint: string };
  if (expectedNonceHex && parsed.nonce !== expectedNonceHex) {
    throw new Error(
      `Witness nonce mismatch: expected ${expectedNonceHex}, got ${parsed.nonce}`,
    );
  }

  const lines = parsed.checkpoint.split("\n");
  if (lines.length !== 4 || lines[3] !== "") {
    throw new Error(
      "Invalid checkpoint format (must be 3 newline-terminated lines)",
    );
  }
  const [origin, sizeStr, rootBase64] = lines;
  if (origin !== NEAR_LOG_ORIGIN) {
    throw new Error(`Unexpected log origin: ${origin}`);
  }

  if (
    !/^[0-9a-f]{64}$/.test(parsed.nonce) ||
    !/^(0|[1-9]\d{0,19})$/.test(sizeStr) ||
    BigInt(sizeStr) >= 1n << 64n
  )
    throw new Error("Invalid checkpoint nonce or tree size");
  const rootBytes = base64ToBytes(rootBase64);
  if (rootBytes.length !== 32) {
    throw new Error(`Invalid root hash length: ${rootBytes.length}`);
  }

  return {
    nonceHex: parsed.nonce,
    origin,
    treeSize: BigInt(sizeStr),
    rootHashHex: `0x${bytesToHex(rootBytes)}`,
    rootHashBase64: rootBase64,
    sigR: `0x${bytesToHex(sigBytes.subarray(0, 32))}`,
    sigS: `0x${bytesToHex(sigBytes.subarray(32, 64))}`,
    rawPayload: payload,
    rawSignatureBase64: signatureBase64,
    signatureVerified,
  };
}

// 解析 NEAR audit/v1 opening 并计算三层 RFC 6962 叶子哈希：sha256(0x00 || sha256(opening))
export function parseAndHashAuditOpening(
  opening: string,
  terms: string,
): {
  parsed: ParsedAuditOpening;
  termsSha256Hex: string;
  commitment: Uint8Array;
  leafHash: Uint8Array;
} {
  const prefix = "near-intents-agent-api/audit/v1\n";
  if (!opening.startsWith(prefix)) {
    throw new Error("Opening missing near-intents-agent-api/audit/v1 prefix");
  }
  const parsed = JSON.parse(opening.slice(prefix.length)) as ParsedAuditOpening;
  if (parsed.action !== "execute.receipt") {
    throw new Error(`Unexpected audit action: ${parsed.action}`);
  }

  const termsBytes = encoder.encode(terms);
  const termsSha256Hex = bytesToHex(sha256(termsBytes));
  if (parsed.evidenceHash !== termsSha256Hex) {
    throw new Error("Opening evidenceHash does not match sha256(terms)");
  }

  // 严格限制原像与合约拼接的字节一致，拒绝重复键、未知字段与非规范排序。
  const { action, createdAt, evidenceHash, resourceId, salt } = parsed;
  if (
    ![createdAt, resourceId, salt].every(
      (v) => typeof v === "string" && v.length > 0,
    ) ||
    base64ToBytes(salt).length !== 32 ||
    bytesToBase64(base64ToBytes(salt)) !== salt ||
    prefix +
      JSON.stringify({ action, createdAt, evidenceHash, resourceId, salt }) !==
      opening
  ) {
    throw new Error("Non-canonical receipt opening");
  }
  const openingBytes = encoder.encode(opening);
  const commitment = sha256(openingBytes);
  const leafPreimage = new Uint8Array(33);
  leafPreimage[0] = 0x00;
  leafPreimage.set(commitment, 1);
  const leafHash = sha256(leafPreimage);

  return { parsed, termsSha256Hex, commitment, leafHash };
}

// C2SP tlog-tiles 路径编码（0 -> 000，1234 -> x001/234）
export function encodeTileIndexPath(index: bigint): string {
  const parts: string[] = [];
  let n = index;
  while (true) {
    const chunk = Number(n % 1000n);
    n = n / 1000n;
    if (parts.length === 0) {
      parts.push(String(chunk).padStart(3, "0"));
    } else {
      parts.push(`x${String(chunk).padStart(3, "0")}`);
    }
    if (n === 0n) break;
  }
  return parts.reverse().join("/");
}

export function tileWidthForSize(
  level: number,
  tileIndex: bigint,
  treeSize: bigint,
): number {
  const row = treeSize >> BigInt(8 * level);
  const full = row >> 8n;
  if (tileIndex < full) return 256;
  if (tileIndex === full) return Number(row & 255n);
  return 0;
}

// 按 RFC 6962 计算给定 (leafIndex, treeSize) 的所有包含证明节点坐标 (level, nodeIndex)
export function computeInclusionNodeCoords(
  leafIndex: bigint,
  treeSize: bigint,
): Array<{ level: number; nodeIndex: bigint }> {
  if (treeSize <= 0n || leafIndex < 0n || leafIndex >= treeSize) {
    throw new Error(
      `leafIndex ${leafIndex} out of bounds for treeSize ${treeSize}`,
    );
  }
  const coords: Array<{ level: number; nodeIndex: bigint }> = [];
  let x = leafIndex ^ (treeSize - 1n);
  let inner = 0;
  while (x > 0n) {
    x >>= 1n;
    inner++;
  }
  // 内部子树兄弟节点
  for (let level = 0; level < inner; level++) {
    const siblingIndex = (leafIndex >> BigInt(level)) ^ 1n;
    coords.push({ level, nodeIndex: siblingIndex });
  }
  // 右边界子树兄弟节点（在更高层永远位于左侧）
  let idx = leafIndex >> BigInt(inner);
  let level = inner;
  while (idx > 0n) {
    if ((idx & 1n) === 1n) {
      coords.push({ level, nodeIndex: idx - 1n });
    }
    idx >>= 1n;
    level++;
  }
  return coords;
}

function hashNode(left: Uint8Array, right: Uint8Array): Uint8Array {
  const buf = new Uint8Array(65);
  buf[0] = 0x01;
  buf.set(left, 1);
  buf.set(right, 33);
  return sha256(buf);
}

// 由底层瓦片按子树递归合成指定 (level, nodeIndex) 的 32 字节节点哈希
function resolveSubtreeHash(
  tileBytes: Uint8Array,
  relLevel: number,
  relIndex: number,
  maxLeavesInTile: number,
): Uint8Array {
  if (relLevel === 0) {
    const off = relIndex * 32;
    return tileBytes.subarray(off, off + 32);
  }
  const span = 1 << relLevel;
  const startLeaf = relIndex * span;
  const half = span >> 1;
  if (startLeaf + half >= maxLeavesInTile) {
    // 非满右边界子树：如果仅落在左半部分，则继续向下收缩
    return resolveSubtreeHash(
      tileBytes,
      relLevel - 1,
      relIndex * 2,
      maxLeavesInTile,
    );
  }
  const left = resolveSubtreeHash(
    tileBytes,
    relLevel - 1,
    relIndex * 2,
    maxLeavesInTile,
  );
  const right = resolveSubtreeHash(
    tileBytes,
    relLevel - 1,
    relIndex * 2 + 1,
    maxLeavesInTile,
  );
  return hashNode(left, right);
}

// 从公开 https://log.agentsonintents.com 拉取瓦片并生成供 Solidity 使用的 bytes32[] inclusionProof
export async function fetchInclusionProofFromTiles(
  leafIndex: bigint,
  treeSize: bigint,
  logBaseUrl: string = LOG_BASE_URL,
): Promise<`0x${string}`[]> {
  const coords = computeInclusionNodeCoords(leafIndex, treeSize);
  const base = logBaseUrl.replace(/\/$/, "");
  const tileCache = new Map<string, { bytes: Uint8Array; width: number }>();

  async function loadTile(
    tileLevel: number,
    tileIndex: bigint,
  ): Promise<{ bytes: Uint8Array; width: number }> {
    const width = tileWidthForSize(tileLevel, tileIndex, treeSize);
    if (width === 0) {
      throw new Error(
        `Empty tile requested: level=${tileLevel}, index=${tileIndex}, size=${treeSize}`,
      );
    }
    const key = `${tileLevel}:${tileIndex}:${width}`;
    const cached = tileCache.get(key);
    if (cached) return cached;

    const path = encodeTileIndexPath(tileIndex);
    const fullUrl = `${base}/tile/${tileLevel}/${path}`;
    const partialUrl = width < 256 ? `${fullUrl}.p/${width}` : fullUrl;

    let resp = await publicRead(partialUrl);
    // C2SP 规范：部分瓦片 404 时回退拉取同名完整瓦片并截取前 width*32 字节
    const fullFallback = resp.status === 404 && width < 256;
    if (fullFallback) {
      resp = await publicRead(fullUrl);
    }
    if (!resp.ok) {
      throw new Error(
        `Failed to fetch log tile ${partialUrl}: HTTP ${resp.status}`,
      );
    }
    const raw = new Uint8Array(await resp.arrayBuffer());
    if (raw.length !== (fullFallback ? 256 : width) * 32)
      throw new Error("Invalid hash tile length");
    const sliced = raw.subarray(0, width * 32);
    const entry = { bytes: sliced, width };
    tileCache.set(key, entry);
    return entry;
  }

  // 高层瓦片仅含完整子树。右侧不足一棵时，拆成不同高度的完整节点并从右向左折叠。
  async function readNode(
    level: number,
    nodeIndex: bigint,
  ): Promise<Uint8Array> {
    const start = nodeIndex << BigInt(level);
    if (start >= treeSize) throw new Error("Invalid subtree");
    if (start + (1n << BigInt(level)) > treeSize) {
      const left = await readNode(level - 1, nodeIndex * 2n);
      if (start + (1n << BigInt(level - 1)) >= treeSize) return left;
      return hashNode(left, await readNode(level - 1, nodeIndex * 2n + 1n));
    }
    const relLevel = level % 8;
    const count = BigInt(256 >> relLevel);
    const tile = await loadTile(Math.floor(level / 8), nodeIndex / count);
    return resolveSubtreeHash(
      tile.bytes,
      relLevel,
      Number(nodeIndex % count),
      tile.width,
    );
  }
  const proof: `0x${string}`[] = [];
  for (const { level, nodeIndex } of coords) {
    proof.push(`0x${bytesToHex(await readNode(level, nodeIndex))}`);
  }
  return proof;
}

// 本地复算 RFC 6962 包含证明根哈希（与 NearLogLightClient.sol computeInclusionRoot 逐位一致）
export function computeInclusionRootLocal(
  leafIndex: bigint,
  treeSize: bigint,
  leafHash: Uint8Array,
  proofHex: `0x${string}`[],
): `0x${string}` {
  if (
    leafHash.length !== 32 ||
    proofHex.length !==
      computeInclusionNodeCoords(leafIndex, treeSize).length ||
    proofHex.some((value) => !/^0x[\da-f]{64}$/i.test(value))
  )
    throw new Error("Malformed inclusion proof");
  let x = leafIndex ^ (treeSize - 1n);
  let inner = 0;
  while (x > 0n) {
    x >>= 1n;
    inner++;
  }

  let h = leafHash;
  for (let level = 0; level < inner; level++) {
    const sibling = hexToBytes(proofHex[level].slice(2));
    if (((leafIndex >> BigInt(level)) & 1n) === 0n) {
      h = hashNode(h, sibling);
    } else {
      h = hashNode(sibling, h);
    }
  }
  for (let i = inner; i < proofHex.length; i++) {
    const sibling = hexToBytes(proofHex[i].slice(2));
    h = hashNode(sibling, h);
  }
  return `0x${bytesToHex(h)}`;
}

// 一站式组装并验证一张真实 NEAR PaymentReceipt，输出可直接上链 BSC 核销的 SolidityReceiptProof
export async function buildVerifiedReceiptBundle(
  receipt: NearPaymentReceiptRaw,
  checkpoint?: WitnessCheckpointData,
  options?: { apiBaseUrl?: string; logBaseUrl?: string },
): Promise<VerifiedReceiptBundle> {
  if (
    receipt.version !== 1 ||
    receipt.origin !== NEAR_LOG_ORIGIN ||
    !/^(0|[1-9]\d{0,19})$/.test(receipt.leaf_index)
  )
    throw new Error("Invalid receipt header");
  // 持久化回读后只信任签名原文，忽略序列化后的通过标志。
  const ckpt = checkpoint
    ? verifyWitnessEnvelope(
        checkpoint.rawPayload,
        checkpoint.rawSignatureBase64,
        checkpoint.nonceHex,
      )
    : await fetchAndVerifyWitnessCheckpoint(options?.apiBaseUrl);
  const leafIndex = BigInt(receipt.leaf_index);
  const { parsed, commitment, leafHash } = parseAndHashAuditOpening(
    receipt.opening,
    receipt.terms,
  );
  const inclusionProof = await fetchInclusionProofFromTiles(
    leafIndex,
    ckpt.treeSize,
    options?.logBaseUrl,
  );
  const computedRootHex = computeInclusionRootLocal(
    leafIndex,
    ckpt.treeSize,
    leafHash,
    inclusionProof,
  );
  const merkleVerified =
    computedRootHex.toLowerCase() === ckpt.rootHashHex.toLowerCase();

  if (!merkleVerified)
    throw new Error("Receipt is not included in the signed tree");
  const termsBytes =
    `0x${bytesToHex(encoder.encode(receipt.terms))}` as `0x${string}`;

  return {
    checkpoint: ckpt,
    opening: parsed,
    terms: JSON.parse(receipt.terms) as Record<string, string | boolean>,
    leafHashHex: `0x${bytesToHex(leafHash)}`,
    commitmentHex: `0x${bytesToHex(commitment)}`,
    computedRootHex,
    merkleVerified,
    solidityProof: {
      treeSize: ckpt.treeSize,
      leafIndex,
      inclusionProof,
      createdAt: parsed.createdAt,
      correlationId: parsed.resourceId,
      saltBase64: parsed.salt,
      termsBytes,
    },
  };
}

// 生成 4 组用于 Judge Audit Console 的链上对抗篡改用例（直接对 BSC 主网合约做 eth_call 实测拒签）
export function buildAdversarialCases(
  validProof: SolidityReceiptProof,
  rawTermsJson: string,
) {
  const parsed = JSON.parse(rawTermsJson) as Record<string, string | boolean>;

  const encode = (obj: Record<string, string | boolean>): `0x${string}` => {
    const sorted = Object.fromEntries(
      Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    return `0x${bytesToHex(encoder.encode(JSON.stringify(sorted)))}`;
  };

  // 1. 篡改金额（伪造多付/少付）-> 触发 Merkle 证明断裂（InvalidMerkleProof）
  const tamperedAmount = { ...parsed };
  if ("amount_out" in tamperedAmount)
    tamperedAmount.amount_out = "999999999999999999999";
  else tamperedAmount.amount = "999999999999999999999";

  // 2. 篡改收款地址 -> 触发 Merkle 证明断裂（InvalidMerkleProof）
  const tamperedRecipient = {
    ...parsed,
    recipient: "0x000000000000000000000000000000000000beef",
  };

  // 3. 篡改隐私标志为 false -> 触发 Merkle 断裂或 ConfidentialityRequired
  const tamperedConfidential = { ...parsed, confidential: false };

  // 4. 重复使用同一 correlationId 重放 -> 触发 ReceiptAlreadyUsed / InvoiceAlreadySettled
  return [
    {
      id: "replay",
      title: "Replay Settled Receipt",
      description:
        "Re-submits the authentic, cryptographically valid mainnet receipt a second time.",
      expectedError: "InvoiceAlreadySettled / ReceiptAlreadyUsed",
      proof: { ...validProof },
    },
    {
      id: "tamper-amount",
      title: "Tamper Payout Amount",
      description:
        "Mutates amount_out in termsBytes to claim an inflated settlement while keeping the Witness Merkle proof.",
      expectedError: "InvalidMerkleProof",
      proof: { ...validProof, termsBytes: encode(tamperedAmount) },
    },
    {
      id: "tamper-recipient",
      title: "Hijack Recipient Address",
      description:
        "Rewrites the recipient field in termsBytes to redirect credit to an attacker address.",
      expectedError: "InvalidMerkleProof",
      proof: { ...validProof, termsBytes: encode(tamperedRecipient) },
    },
    {
      id: "tamper-confidential",
      title: "Downgrade Confidentiality Flag",
      description:
        "Flips confidential from true to false to simulate a non-private payment claim.",
      expectedError: "InvalidMerkleProof / ConfidentialityRequired",
      proof: { ...validProof, termsBytes: encode(tamperedConfidential) },
    },
  ];
}

// 公开条目瓦片的每个承诺前面都有两字节大端长度，与不带前缀的哈希瓦片不同。
export function readCommitment(tile: Uint8Array, position: number) {
  const offset = position * 34;
  if (
    !Number.isInteger(position) ||
    position < 0 ||
    tile.length % 34 ||
    offset + 34 > tile.length ||
    tile[offset] !== 0 ||
    tile[offset + 1] !== 32
  ) {
    throw new Error("Malformed commitment entry");
  }
  return tile.slice(offset + 2, offset + 34);
}

export async function verifyPublicLeaf(
  ckpt: WitnessCheckpointData,
  base: string = LOG_BASE_URL,
  index = ckpt.treeSize - 1n,
) {
  const tile = index / 256n;
  const width = tileWidthForSize(0, tile, ckpt.treeSize);
  const url = `${base}/tile/entries/${encodeTileIndexPath(tile)}`;
  let resp = await publicRead(width === 256 ? url : `${url}.p/${width}`);
  if (resp.status === 404 && width < 256) resp = await publicRead(url);
  if (!resp.ok) throw new Error(`Entry tile HTTP ${resp.status}`);
  const commitment = readCommitment(
    new Uint8Array(await resp.arrayBuffer()),
    Number(index % 256n),
  );
  const leaf = sha256(new Uint8Array([0, ...commitment]));
  const proof = await fetchInclusionProofFromTiles(index, ckpt.treeSize, base);
  const root = computeInclusionRootLocal(index, ckpt.treeSize, leaf, proof);
  if (root !== ckpt.rootHashHex) throw new Error("Witness root mismatch");
  return { index, proof, root };
}

// 合约 ABI 使用 rootHash 字段，日志解析器区分原始 Base64 和十六进制。
export function checkpointArgs({
  nonceHex,
  treeSize,
  rootHashHex,
  sigR,
  sigS,
}: WitnessCheckpointData) {
  return { nonceHex, treeSize, rootHash: rootHashHex, sigR, sigS };
}

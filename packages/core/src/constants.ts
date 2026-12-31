// SealPay 核心常量、BSC 主网 Omni 资产清单与合约 ABI 定义
// 严格钉死 NEAR Intents Agent API 的固定 Witness 公钥与透明日志 Origin，禁止运行时从外部 API 覆盖

export const NEAR_LOG_ORIGIN = "api.agentsonintents.com/log" as const;
export const NEAR_WITNESS_DOMAIN =
  "naa-checkpoint-witness/v1/response\n" as const;
export const NEAR_WITNESS_PUBLIC_KEY_HEX =
  "598165a18b588f504e159c0e2573d73983ae22bf15cf80d36902276d63a11101" as const;

export const AGENT_API_BASE_URL = "https://api.agentsonintents.com" as const;
export const LOG_BASE_URL = "https://log.agentsonintents.com" as const;
export const ONECLICK_API_BASE_URL = "https://1click.chaindefuser.com" as const;
export const NEAR_MAINNET_RPC_URL = "https://rpc.mainnet.fastnear.com" as const;
export const BSC_MAINNET_RPC_URL = "https://bsc-dataseed.bnbchain.org" as const;
// 审计页会读较早的交易。部分公共服务只允许带凭证查询历史数据。
export const BSC_READ_ENDPOINTS = [
  "https://bsc-dataseed-public.bnbchain.org",
  "https://bsc-dataseed.defibit.io",
  BSC_MAINNET_RPC_URL,
] as const;
export const BSC_CHAIN_ID = 56 as const;

// 2026-11-09 之后 BSC 资产已全面迁移至 Omni nep141（严禁使用旧版 nep245 HOT 桥 DEPRECATED 资产）
// 注意：BSC 主网 USDT 与 USDC 精度均为 18 位小数（非 6 位）
export const BSC_ASSETS = {
  USDT: {
    symbol: "USDT",
    name: "Tether USD (BEP-20)",
    assetId: "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near",
    contractAddress:
      "0x55d398326f99059ff775485246999027b3197955" as `0x${string}`,
    decimals: 18,
    chain: "bsc",
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin (BEP-20)",
    assetId: "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near",
    contractAddress:
      "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d" as `0x${string}`,
    decimals: 18,
    chain: "bsc",
  },
  BNB: {
    symbol: "BNB",
    name: "BNB (Native)",
    assetId: "nep141:bnb.omdep.near",
    contractAddress:
      "0x0000000000000000000000000000000000000000" as `0x${string}`,
    decimals: 18,
    chain: "bsc",
  },
} as const;

export const NEAR_LOG_LIGHT_CLIENT_ABI = [
  {
    type: "function",
    name: "WITNESS_PUBLIC_KEY",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "LOG_ORIGIN",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "roots",
    stateMutability: "view",
    inputs: [{ name: "treeSize", type: "uint64" }],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "latestTreeSize",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint64" }],
  },
  {
    type: "function",
    name: "latestRoot",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "checkpointCount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "submitWitnessCheckpoint",
    stateMutability: "nonpayable",
    inputs: [
      { name: "nonceHex", type: "string" },
      { name: "treeSize", type: "uint64" },
      { name: "rootHash", type: "bytes32" },
      { name: "sigR", type: "bytes32" },
      { name: "sigS", type: "bytes32" },
    ],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "computeInclusionRoot",
    stateMutability: "pure",
    inputs: [
      { name: "leafIndex", type: "uint64" },
      { name: "treeSize", type: "uint64" },
      { name: "leafHash", type: "bytes32" },
      { name: "proof", type: "bytes32[]" },
    ],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "verifyInclusion",
    stateMutability: "view",
    inputs: [
      { name: "treeSize", type: "uint64" },
      { name: "leafIndex", type: "uint64" },
      { name: "leafHash", type: "bytes32" },
      { name: "proof", type: "bytes32[]" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

export const CONFIDENTIAL_INVOICE_VAULT_ABI = [
  // 从交易事件取真实编号，避免并发开票时误用模拟返回值。
  {
    type: "event",
    name: "InvoiceCreated",
    inputs: [
      { name: "invoiceId", type: "uint256", indexed: true },
      { name: "merchant", type: "address", indexed: true },
      { name: "termsHash", type: "bytes32", indexed: true },
      { name: "expectedReference", type: "string" },
      { name: "expectedRecipient", type: "string" },
      { name: "expectedAsset", type: "string" },
      { name: "expectedAmount", type: "string" },
      { name: "expectedChain", type: "string" },
      { name: "exactOutput", type: "bool" },
    ],
  },
  {
    type: "event",
    name: "InvoiceSettled",
    inputs: [
      { name: "invoiceId", type: "uint256", indexed: true },
      { name: "merchant", type: "address", indexed: true },
      { name: "correlationNullifier", type: "bytes32", indexed: true },
      { name: "treeSize", type: "uint64" },
      { name: "leafIndex", type: "uint64" },
      { name: "leafHash", type: "bytes32" },
      { name: "settlementHash", type: "string" },
    ],
  },
  {
    type: "function",
    name: "lightClient",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
  {
    type: "function",
    name: "invoiceCount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "usedReceipts",
    stateMutability: "view",
    inputs: [{ name: "nullifier", type: "bytes32" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "getInvoice",
    stateMutability: "view",
    inputs: [{ name: "invoiceId", type: "uint256" }],
    outputs: [
      {
        type: "tuple",
        components: [
          { name: "merchant", type: "address" },
          { name: "termsHash", type: "bytes32" },
          { name: "expectedRecipient", type: "string" },
          { name: "expectedAsset", type: "string" },
          { name: "expectedAmount", type: "string" },
          { name: "expectedChain", type: "string" },
          { name: "expectedReference", type: "string" },
          { name: "exactOutput", type: "bool" },
          { name: "requireConfidential", type: "bool" },
          { name: "createdAt", type: "uint64" },
          { name: "expiresAt", type: "uint64" },
          { name: "settled", type: "bool" },
          { name: "settledNullifier", type: "bytes32" },
          { name: "settledTreeSize", type: "uint64" },
          { name: "settledLeafIndex", type: "uint64" },
          { name: "settledAt", type: "uint64" },
          { name: "settlementHash", type: "string" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "createInvoice",
    stateMutability: "nonpayable",
    inputs: [
      { name: "termsHash", type: "bytes32" },
      { name: "expectedRecipient", type: "string" },
      { name: "expectedAsset", type: "string" },
      { name: "expectedAmount", type: "string" },
      { name: "expectedChain", type: "string" },
      { name: "exactOutput", type: "bool" },
      { name: "expiresAt", type: "uint64" },
    ],
    outputs: [{ name: "invoiceId", type: "uint256" }],
  },
  {
    type: "function",
    name: "checkReceiptForInvoice",
    stateMutability: "view",
    inputs: [
      { name: "invoiceId", type: "uint256" },
      {
        name: "rp",
        type: "tuple",
        components: [
          { name: "treeSize", type: "uint64" },
          { name: "leafIndex", type: "uint64" },
          { name: "inclusionProof", type: "bytes32[]" },
          { name: "createdAt", type: "string" },
          { name: "correlationId", type: "string" },
          { name: "saltBase64", type: "string" },
          { name: "termsBytes", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "leafHash", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "settlementHash", type: "string" },
    ],
  },
  {
    type: "function",
    name: "auditReceiptForInvoice",
    stateMutability: "view",
    inputs: [
      { name: "invoiceId", type: "uint256" },
      {
        name: "rp",
        type: "tuple",
        components: [
          { name: "treeSize", type: "uint64" },
          { name: "leafIndex", type: "uint64" },
          { name: "inclusionProof", type: "bytes32[]" },
          { name: "createdAt", type: "string" },
          { name: "correlationId", type: "string" },
          { name: "saltBase64", type: "string" },
          { name: "termsBytes", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "leafHash", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "settlementHash", type: "string" },
    ],
  },
  {
    type: "function",
    name: "settleWithReceipt",
    stateMutability: "nonpayable",
    inputs: [
      { name: "invoiceId", type: "uint256" },
      {
        name: "rp",
        type: "tuple",
        components: [
          { name: "treeSize", type: "uint64" },
          { name: "leafIndex", type: "uint64" },
          { name: "inclusionProof", type: "bytes32[]" },
          { name: "createdAt", type: "string" },
          { name: "correlationId", type: "string" },
          { name: "saltBase64", type: "string" },
          { name: "termsBytes", type: "bytes" },
        ],
      },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "settleWithCheckpointAndReceipt",
    stateMutability: "nonpayable",
    inputs: [
      { name: "invoiceId", type: "uint256" },
      {
        name: "ckpt",
        type: "tuple",
        components: [
          { name: "nonceHex", type: "string" },
          { name: "treeSize", type: "uint64" },
          { name: "rootHash", type: "bytes32" },
          { name: "sigR", type: "bytes32" },
          { name: "sigS", type: "bytes32" },
        ],
      },
      {
        name: "rp",
        type: "tuple",
        components: [
          { name: "treeSize", type: "uint64" },
          { name: "leafIndex", type: "uint64" },
          { name: "inclusionProof", type: "bytes32[]" },
          { name: "createdAt", type: "string" },
          { name: "correlationId", type: "string" },
          { name: "saltBase64", type: "string" },
          { name: "termsBytes", type: "bytes" },
        ],
      },
    ],
    outputs: [],
  },
  { type: "error", name: "InvalidParameter", inputs: [] },
  {
    type: "error",
    name: "InvoiceNotFound",
    inputs: [{ name: "invoiceId", type: "uint256" }],
  },
  {
    type: "error",
    name: "InvoiceAlreadySettled",
    inputs: [{ name: "invoiceId", type: "uint256" }],
  },
  {
    type: "error",
    name: "InvoiceExpired",
    inputs: [{ name: "invoiceId", type: "uint256" }],
  },
  { type: "error", name: "InvalidOpeningField", inputs: [] },
  { type: "error", name: "InvalidSaltBase64", inputs: [] },
  {
    type: "error",
    name: "ReceiptAlreadyUsed",
    inputs: [{ name: "nullifier", type: "bytes32" }],
  },
  {
    type: "error",
    name: "CheckpointNotVerified",
    inputs: [{ name: "treeSize", type: "uint64" }],
  },
  {
    type: "error",
    name: "InvalidMerkleProof",
    inputs: [
      { name: "computedRoot", type: "bytes32" },
      { name: "expectedRoot", type: "bytes32" },
    ],
  },
  { type: "error", name: "InvalidTermsJson", inputs: [] },
  { type: "error", name: "DuplicateJsonKey", inputs: [] },
  { type: "error", name: "UnknownJsonKey", inputs: [] },
  { type: "error", name: "MissingSettlementHash", inputs: [] },
  { type: "error", name: "ConfidentialityRequired", inputs: [] },
  { type: "error", name: "TypeMismatch", inputs: [] },
  { type: "error", name: "ChainMismatch", inputs: [] },
  { type: "error", name: "RecipientMismatch", inputs: [] },
  { type: "error", name: "AssetMismatch", inputs: [] },
  { type: "error", name: "ReferenceMismatch", inputs: [] },
  { type: "error", name: "AmountMismatch", inputs: [] },
  { type: "error", name: "ExactOutputModeViolation", inputs: [] },
  { type: "error", name: "MemoNotExpected", inputs: [] },
] as const;

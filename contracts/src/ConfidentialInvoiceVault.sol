// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {NearLogLightClient} from "./NearLogLightClient.sol";

/// @title ConfidentialInvoiceVault
/// @notice Payer-anonymous B2B invoice & settlement vault on BNB Chain.
/// @dev Merchants create invoices referencing off-chain commercial terms (`termsHash`).
///      Payers settle privately via NEAR Confidential Intents (Agent API TEE + Private Shard),
///      hiding payer treasury address, balance, and co-payees. Anyone can then submit the
///      NEAR Witnessed Transparency Log payment receipt to cryptographically settle the invoice
///      on BNB Chain without ever revealing who paid.
contract ConfidentialInvoiceVault {
    NearLogLightClient public immutable lightClient;

    struct Invoice {
        address merchant;
        bytes32 termsHash;
        string expectedRecipient;
        string expectedAsset;
        string expectedAmount;
        string expectedChain; // "bsc" for withdraw, "" for confidential internal transfer
        string expectedReference;
        bool exactOutput; // true -> withdraw must use exact-output (max_amount_in + amount_out)
        bool requireConfidential;
        uint64 createdAt;
        uint64 expiresAt; // 0 = no expiry
        bool settled;
        bytes32 settledNullifier;
        uint64 settledTreeSize;
        uint64 settledLeafIndex;
        uint64 settledAt;
        string settlementHash;
    }

    struct ReceiptProof {
        uint64 treeSize;
        uint64 leafIndex;
        bytes32[] inclusionProof;
        string createdAt;
        string correlationId;
        string saltBase64;
        bytes termsBytes;
    }

    struct WitnessCheckpoint {
        string nonceHex;
        uint64 treeSize;
        bytes32 rootHash;
        bytes32 sigR;
        bytes32 sigS;
    }

    struct ParsedTerms {
        uint32 seenMask;
        bool confidential;
        string opType;
        string asset;
        string amount;
        string amountOut;
        string recipient;
        string chain;
        string refId;
        string settlementHash;
    }

    uint256 public invoiceCount;
    mapping(uint256 => Invoice) private _invoices;
    mapping(bytes32 => bool) public usedReceipts;

    // Bit positions for closed flat JSON key set in NEAR Agent API receipts
    uint32 private constant BIT_TYPE = 1 << 0;
    uint32 private constant BIT_ASSET = 1 << 1;
    uint32 private constant BIT_AMOUNT = 1 << 2;
    uint32 private constant BIT_AMOUNT_OUT = 1 << 3;
    uint32 private constant BIT_MAX_AMOUNT_IN = 1 << 4;
    uint32 private constant BIT_MIN_AMOUNT_OUT = 1 << 5;
    uint32 private constant BIT_RECIPIENT = 1 << 6;
    uint32 private constant BIT_CHAIN = 1 << 7;
    uint32 private constant BIT_REFERENCE = 1 << 8;
    uint32 private constant BIT_MEMO = 1 << 9;
    uint32 private constant BIT_CONFIDENTIAL = 1 << 10;
    uint32 private constant BIT_INTENT_HASH = 1 << 11;
    uint32 private constant BIT_TRANSFER_INTENT_HASH = 1 << 12;
    uint32 private constant BIT_TX_HASH = 1 << 13;
    uint32 private constant BIT_DEST_TX_HASH = 1 << 14;
    uint32 private constant BIT_SETTLEMENT_TX_HASH = 1 << 15;
    uint32 private constant BIT_RECEIPT_HASH = 1 << 16;

    uint32 private constant ANY_SETTLEMENT_HASH_MASK =
        BIT_INTENT_HASH |
        BIT_TRANSFER_INTENT_HASH |
        BIT_TX_HASH |
        BIT_DEST_TX_HASH |
        BIT_SETTLEMENT_TX_HASH |
        BIT_RECEIPT_HASH;

    bytes16 private constant HEX_DIGITS = "0123456789abcdef";

    event InvoiceCreated(
        uint256 indexed invoiceId,
        address indexed merchant,
        bytes32 indexed termsHash,
        string expectedReference,
        string expectedRecipient,
        string expectedAsset,
        string expectedAmount,
        string expectedChain,
        bool exactOutput
    );

    event InvoiceSettled(
        uint256 indexed invoiceId,
        address indexed merchant,
        bytes32 indexed correlationNullifier,
        uint64 treeSize,
        uint64 leafIndex,
        bytes32 leafHash,
        string settlementHash
    );

    error InvalidParameter();
    error InvoiceNotFound(uint256 invoiceId);
    error InvoiceAlreadySettled(uint256 invoiceId);
    error InvoiceExpired(uint256 invoiceId);
    error InvalidOpeningField();
    error InvalidSaltBase64();
    error ReceiptAlreadyUsed(bytes32 nullifier);
    error CheckpointNotVerified(uint64 treeSize);
    error InvalidMerkleProof(bytes32 computedRoot, bytes32 expectedRoot);
    error InvalidTermsJson();
    error DuplicateJsonKey();
    error UnknownJsonKey();
    error MissingSettlementHash();
    error ConfidentialityRequired();
    error TypeMismatch();
    error ChainMismatch();
    error RecipientMismatch();
    error AssetMismatch();
    error ReferenceMismatch();
    error AmountMismatch();
    error ExactOutputModeViolation();
    error MemoNotExpected();

    constructor(address lightClient_) {
        if (lightClient_ == address(0)) revert InvalidParameter();
        lightClient = NearLogLightClient(lightClient_);
    }

    /// @notice Permissionlessly creates a new confidential invoice on BNB Chain.
    /// @param termsHash Commitment to off-chain invoice PDF / deliverable terms.
    /// @param expectedRecipient Target recipient string (empty defaults to lowercase msg.sender).
    /// @param expectedAsset NEAR Intents assetId (e.g. Omni BSC USDT).
    /// @param expectedAmount Exact atomic integer string expected by merchant.
    /// @param expectedChain Target chain for withdraw (e.g. "bsc"), or "" for Private Shard transfer.
    /// @param exactOutput True if withdraw must use Exact Output (amount_out + max_amount_in).
    /// @param expiresAt Optional unix expiry timestamp (0 = never expires).
    function createInvoice(
        bytes32 termsHash,
        string calldata expectedRecipient,
        string calldata expectedAsset,
        string calldata expectedAmount,
        string calldata expectedChain,
        bool exactOutput,
        uint64 expiresAt
    ) external returns (uint256 invoiceId) {
        if (termsHash == bytes32(0)) revert InvalidParameter();
        if (bytes(expectedAsset).length == 0 || bytes(expectedAmount).length == 0) {
            revert InvalidParameter();
        }
        if (bytes(expectedChain).length == 0 && exactOutput) revert InvalidParameter();
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert InvalidParameter();

        unchecked {
            invoiceId = ++invoiceCount;
        }

        string memory recipient = bytes(expectedRecipient).length == 0
            ? _addressToLowerHex(msg.sender)
            : expectedRecipient;

        string memory referenceId = string.concat(
            "sealpay-v1-",
            _uintToString(invoiceId),
            "-",
            _shortHex4(termsHash)
        );

        _invoices[invoiceId] = Invoice({
            merchant: msg.sender,
            termsHash: termsHash,
            expectedRecipient: recipient,
            expectedAsset: expectedAsset,
            expectedAmount: expectedAmount,
            expectedChain: expectedChain,
            expectedReference: referenceId,
            exactOutput: exactOutput,
            requireConfidential: true,
            createdAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            settled: false,
            settledNullifier: bytes32(0),
            settledTreeSize: 0,
            settledLeafIndex: 0,
            settledAt: 0,
            settlementHash: ""
        });

        emit InvoiceCreated(
            invoiceId,
            msg.sender,
            termsHash,
            referenceId,
            recipient,
            expectedAsset,
            expectedAmount,
            expectedChain,
            exactOutput
        );
    }

    /// @notice Returns full invoice details.
    function getInvoice(uint256 invoiceId) external view returns (Invoice memory) {
        if (invoiceId == 0 || invoiceId > invoiceCount) revert InvoiceNotFound(invoiceId);
        return _invoices[invoiceId];
    }

    /// @notice Atomically verifies a Witness checkpoint and settles an invoice in a single transaction.
    function settleWithCheckpointAndReceipt(
        uint256 invoiceId,
        WitnessCheckpoint calldata ckpt,
        ReceiptProof calldata rp
    ) external {
        if (ckpt.treeSize != rp.treeSize) revert InvalidParameter();
        lightClient.submitWitnessCheckpoint(
            ckpt.nonceHex,
            ckpt.treeSize,
            ckpt.rootHash,
            ckpt.sigR,
            ckpt.sigS
        );
        _settle(invoiceId, rp);
    }

    /// @notice Settles an invoice against an already-verified Witness checkpoint in `lightClient`.
    function settleWithReceipt(uint256 invoiceId, ReceiptProof calldata rp) external {
        _settle(invoiceId, rp);
    }

    /// @notice Read-only verification endpoint enabling wallet-free Judge Audit Console checks & tamper tests.
    function checkReceiptForInvoice(
        uint256 invoiceId,
        ReceiptProof calldata rp
    )
        external
        view
        returns (bytes32 leafHash, bytes32 nullifier, string memory settlementHash)
    {
        return _verifyReceipt(invoiceId, rp, true);
    }

    /// @notice 复核历史付款的包含证明与发票条款。仅供审计，跳过已核销及过期判断，不更新任何状态。
    function auditReceiptForInvoice(uint256 invoiceId, ReceiptProof calldata rp)
        external view returns (bytes32 leafHash, bytes32 nullifier, string memory settlementHash)
    {
        return _verifyReceipt(invoiceId, rp, false);
    }

    /// @notice Reconstructs the exact audit opening and three-layer RFC 6962 leaf hash.
    function computeReceiptLeafHash(
        string calldata createdAt,
        string calldata correlationId,
        string calldata saltBase64,
        bytes calldata termsBytes
    ) public pure returns (bytes32 leafHash, bytes32 commitment, bytes32 termsSha256) {
        _validateOpeningToken(createdAt, 1, 64);
        _validateOpeningToken(correlationId, 4, 128);
        _validateSaltBase64(saltBase64);

        termsSha256 = sha256(termsBytes);
        bytes memory opening = abi.encodePacked(
            'near-intents-agent-api/audit/v1\n{"action":"execute.receipt","createdAt":"',
            createdAt,
            '","evidenceHash":"',
            _bytes32ToLowerHex(termsSha256),
            '","resourceId":"',
            correlationId,
            '","salt":"',
            saltBase64,
            '"}'
        );
        commitment = sha256(opening);
        leafHash = sha256(abi.encodePacked(bytes1(0x00), commitment));
    }

    function _settle(uint256 invoiceId, ReceiptProof calldata rp) private {
        (bytes32 leafHash, bytes32 nullifier, string memory settlementHash) = _verifyReceipt(
            invoiceId,
            rp,
            true
        );

        Invoice storage inv = _invoices[invoiceId];
        usedReceipts[nullifier] = true;
        inv.settled = true;
        inv.settledNullifier = nullifier;
        inv.settledTreeSize = rp.treeSize;
        inv.settledLeafIndex = rp.leafIndex;
        inv.settledAt = uint64(block.timestamp);
        inv.settlementHash = settlementHash;

        emit InvoiceSettled(
            invoiceId,
            inv.merchant,
            nullifier,
            rp.treeSize,
            rp.leafIndex,
            leafHash,
            settlementHash
        );
    }

    function _verifyReceipt(
        uint256 invoiceId,
        ReceiptProof calldata rp,
        bool checkUnsettled
    )
        private
        view
        returns (bytes32 leafHash, bytes32 nullifier, string memory settlementHash)
    {
        if (invoiceId == 0 || invoiceId > invoiceCount) revert InvoiceNotFound(invoiceId);
        Invoice storage inv = _invoices[invoiceId];
        if (checkUnsettled && inv.settled) revert InvoiceAlreadySettled(invoiceId);
        if (checkUnsettled && inv.expiresAt != 0 && block.timestamp > inv.expiresAt) {
            revert InvoiceExpired(invoiceId);
        }

        // 1. Replay protection nullifier bound to opening.resourceId (correlation_id)
        nullifier = keccak256(bytes(rp.correlationId));
        if (checkUnsettled && usedReceipts[nullifier]) revert ReceiptAlreadyUsed(nullifier);

        // 2. Reconstruct three-layer RFC 6962 leaf hash & verify Merkle inclusion against Witness root
        (leafHash, , ) = computeReceiptLeafHash(
            rp.createdAt,
            rp.correlationId,
            rp.saltBase64,
            rp.termsBytes
        );

        bytes32 expectedRoot = lightClient.roots(rp.treeSize);
        if (expectedRoot == bytes32(0)) revert CheckpointNotVerified(rp.treeSize);

        bytes32 computedRoot = lightClient.computeInclusionRoot(
            rp.leafIndex,
            rp.treeSize,
            leafHash,
            rp.inclusionProof
        );
        if (computedRoot != expectedRoot) {
            revert InvalidMerkleProof(computedRoot, expectedRoot);
        }

        // 3. Strict flat canonical JSON parse & semantic enforcement matching SDK verifyPaymentReceipt
        ParsedTerms memory parsed = _parseFlatTerms(rp.termsBytes);

        if ((parsed.seenMask & ANY_SETTLEMENT_HASH_MASK) == 0) revert MissingSettlementHash();
        if ((parsed.seenMask & BIT_CONFIDENTIAL) == 0) revert InvalidTermsJson();
        if (inv.requireConfidential && !parsed.confidential) revert ConfidentialityRequired();

        if ((parsed.seenMask & BIT_RECIPIENT) == 0 || !_eq(parsed.recipient, inv.expectedRecipient)) {
            revert RecipientMismatch();
        }
        if ((parsed.seenMask & BIT_ASSET) == 0 || !_eq(parsed.asset, inv.expectedAsset)) {
            revert AssetMismatch();
        }
        if ((parsed.seenMask & BIT_REFERENCE) == 0 || !_eq(parsed.refId, inv.expectedReference)) {
            revert ReferenceMismatch();
        }

        bool expectWithdraw = bytes(inv.expectedChain).length > 0;
        if (expectWithdraw) {
            if (!_eq(parsed.opType, "withdraw")) revert TypeMismatch();
            if ((parsed.seenMask & BIT_CHAIN) == 0 || !_eq(parsed.chain, inv.expectedChain)) {
                revert ChainMismatch();
            }
            if ((parsed.seenMask & BIT_MEMO) != 0) revert MemoNotExpected();

            bool hasAmount = (parsed.seenMask & BIT_AMOUNT) != 0;
            bool hasAmountOut = (parsed.seenMask & BIT_AMOUNT_OUT) != 0;
            bool hasMaxIn = (parsed.seenMask & BIT_MAX_AMOUNT_IN) != 0;
            bool hasMinOut = (parsed.seenMask & BIT_MIN_AMOUNT_OUT) != 0;

            if (inv.exactOutput) {
                // SDK semantics: exact-output withdraw requires BOTH amount_out AND max_amount_in,
                // and forbids amount / min_amount_out.
                if (!hasMaxIn || !hasAmountOut || hasAmount || hasMinOut) {
                    revert ExactOutputModeViolation();
                }
                if (!_eq(parsed.amountOut, inv.expectedAmount)) revert AmountMismatch();
            } else {
                // Exact-input withdraw requires amount and forbids max_amount_in.
                if (!hasAmount || hasMaxIn) revert ExactOutputModeViolation();
                if (!_eq(parsed.amount, inv.expectedAmount)) revert AmountMismatch();
            }
        } else {
            if (!_eq(parsed.opType, "transfer")) revert TypeMismatch();
            if (
                (parsed.seenMask & (BIT_CHAIN | BIT_MEMO | BIT_AMOUNT_OUT | BIT_MAX_AMOUNT_IN | BIT_MIN_AMOUNT_OUT)) != 0
            ) {
                revert ChainMismatch();
            }
            if ((parsed.seenMask & BIT_AMOUNT) == 0 || !_eq(parsed.amount, inv.expectedAmount)) {
                revert AmountMismatch();
            }
        }

        settlementHash = parsed.settlementHash;
    }

    // 单遍扁平规范 JSON 扫描器：解析 NEAR Agent API 收据 terms，
    // 拒绝空白、嵌套、重复键、未知键、反斜杠转义与控制字符，与 SDK verifyPaymentReceipt 语义一致。
    function _parseFlatTerms(bytes calldata b) private pure returns (ParsedTerms memory t) {
        uint256 len = b.length;
        if (len < 2 || b[0] != "{" || b[len - 1] != "}") revert InvalidTermsJson();
        uint256 i = 1;
        if (len == 2) revert InvalidTermsJson(); // empty object invalid

        while (true) {
            (string memory key, uint256 nextIdx) = _readJsonString(b, i, false);
            i = nextIdx;
            if (i >= len || b[i] != ":") revert InvalidTermsJson();
            unchecked {
                ++i;
            }
            if (i >= len) revert InvalidTermsJson();

            bytes32 kh = keccak256(bytes(key));
            if (kh == keccak256("confidential")) {
                _markKey(t, BIT_CONFIDENTIAL);
                if (i + 4 <= len && _sliceEq(b, i, "true")) {
                    t.confidential = true;
                    i += 4;
                } else if (i + 5 <= len && _sliceEq(b, i, "false")) {
                    t.confidential = false;
                    i += 5;
                } else {
                    revert InvalidTermsJson();
                }
            } else {
                bool allowEmpty = (kh == keccak256("memo"));
                (string memory val, uint256 afterVal) = _readJsonString(b, i, allowEmpty);
                i = afterVal;
                _assignStringField(t, kh, val);
            }

            if (i >= len) revert InvalidTermsJson();
            if (b[i] == "}") {
                if (i != len - 1) revert InvalidTermsJson();
                break;
            }
            if (b[i] != ",") revert InvalidTermsJson();
            unchecked {
                ++i;
            }
        }
    }

    function _assignStringField(ParsedTerms memory t, bytes32 kh, string memory val) private pure {
        if (kh == keccak256("type")) {
            _markKey(t, BIT_TYPE);
            t.opType = val;
        } else if (kh == keccak256("asset")) {
            _markKey(t, BIT_ASSET);
            t.asset = val;
        } else if (kh == keccak256("amount")) {
            _markKey(t, BIT_AMOUNT);
            t.amount = val;
        } else if (kh == keccak256("amount_out")) {
            _markKey(t, BIT_AMOUNT_OUT);
            t.amountOut = val;
        } else if (kh == keccak256("max_amount_in")) {
            _markKey(t, BIT_MAX_AMOUNT_IN);
        } else if (kh == keccak256("min_amount_out")) {
            _markKey(t, BIT_MIN_AMOUNT_OUT);
        } else if (kh == keccak256("recipient")) {
            _markKey(t, BIT_RECIPIENT);
            t.recipient = val;
        } else if (kh == keccak256("chain")) {
            _markKey(t, BIT_CHAIN);
            t.chain = val;
        } else if (kh == keccak256("reference")) {
            _markKey(t, BIT_REFERENCE);
            t.refId = val;
        } else if (kh == keccak256("memo")) {
            _markKey(t, BIT_MEMO);
        } else if (kh == keccak256("destination_tx_hash")) {
            _markKey(t, BIT_DEST_TX_HASH);
            t.settlementHash = val; // highest priority display hash
        } else if (kh == keccak256("settlement_tx_hash")) {
            _markKey(t, BIT_SETTLEMENT_TX_HASH);
            if (bytes(t.settlementHash).length == 0) t.settlementHash = val;
        } else if (kh == keccak256("tx_hash")) {
            _markKey(t, BIT_TX_HASH);
            if (bytes(t.settlementHash).length == 0) t.settlementHash = val;
        } else if (kh == keccak256("intent_hash")) {
            _markKey(t, BIT_INTENT_HASH);
            if (bytes(t.settlementHash).length == 0) t.settlementHash = val;
        } else if (kh == keccak256("transfer_intent_hash")) {
            _markKey(t, BIT_TRANSFER_INTENT_HASH);
            if (bytes(t.settlementHash).length == 0) t.settlementHash = val;
        } else if (kh == keccak256("receipt_hash")) {
            _markKey(t, BIT_RECEIPT_HASH);
            if (bytes(t.settlementHash).length == 0) t.settlementHash = val;
        } else {
            revert UnknownJsonKey();
        }
    }

    function _markKey(ParsedTerms memory t, uint32 bit) private pure {
        if ((t.seenMask & bit) != 0) revert DuplicateJsonKey();
        t.seenMask |= bit;
    }

    function _readJsonString(
        bytes calldata b,
        uint256 start,
        bool allowEmpty
    ) private pure returns (string memory out, uint256 nextIdx) {
        uint256 len = b.length;
        if (start >= len || b[start] != '"') revert InvalidTermsJson();
        uint256 p = start + 1;
        uint256 contentStart = p;
        while (p < len) {
            bytes1 c = b[p];
            if (c == '"') {
                uint256 strLen = p - contentStart;
                if (!allowEmpty && strLen == 0) revert InvalidTermsJson();
                return (string(b[contentStart:p]), p + 1);
            }
            if (uint8(c) < 0x20 || c == "\\") revert InvalidTermsJson();
            unchecked {
                ++p;
            }
        }
        revert InvalidTermsJson();
    }

    function _sliceEq(bytes calldata b, uint256 start, bytes memory literal) private pure returns (bool) {
        for (uint256 i = 0; i < literal.length; ) {
            if (b[start + i] != literal[i]) return false;
            unchecked {
                ++i;
            }
        }
        return true;
    }

    function _validateOpeningToken(string calldata s, uint256 minLen, uint256 maxLen) private pure {
        bytes calldata b = bytes(s);
        if (b.length < minLen || b.length > maxLen) revert InvalidOpeningField();
        for (uint256 i = 0; i < b.length; ) {
            bytes1 c = b[i];
            if (uint8(c) < 0x20 || c == '"' || c == "\\") revert InvalidOpeningField();
            unchecked {
                ++i;
            }
        }
    }

    function _validateSaltBase64(string calldata s) private pure {
        bytes calldata b = bytes(s);
        if (b.length != 44 || b[43] != "=") revert InvalidSaltBase64();
        for (uint256 i = 0; i < 43; ) {
            bytes1 c = b[i];
            bool ok = (c >= "A" && c <= "Z") ||
                (c >= "a" && c <= "z") ||
                (c >= "0" && c <= "9") ||
                c == "+" ||
                c == "/";
            if (!ok) revert InvalidSaltBase64();
            unchecked {
                ++i;
            }
        }
    }

    function _bytes32ToLowerHex(bytes32 value) private pure returns (string memory) {
        bytes memory buf = new bytes(64);
        for (uint256 i = 0; i < 32; ) {
            uint8 v = uint8(value[i]);
            buf[i * 2] = HEX_DIGITS[v >> 4];
            buf[i * 2 + 1] = HEX_DIGITS[v & 0x0f];
            unchecked {
                ++i;
            }
        }
        return string(buf);
    }

    function _shortHex4(bytes32 value) private pure returns (string memory) {
        bytes memory buf = new bytes(8);
        for (uint256 i = 0; i < 4; ) {
            uint8 v = uint8(value[i]);
            buf[i * 2] = HEX_DIGITS[v >> 4];
            buf[i * 2 + 1] = HEX_DIGITS[v & 0x0f];
            unchecked {
                ++i;
            }
        }
        return string(buf);
    }

    function _addressToLowerHex(address addr) private pure returns (string memory) {
        bytes20 raw = bytes20(addr);
        bytes memory buf = new bytes(42);
        buf[0] = "0";
        buf[1] = "x";
        for (uint256 i = 0; i < 20; ) {
            uint8 v = uint8(raw[i]);
            buf[2 + i * 2] = HEX_DIGITS[v >> 4];
            buf[2 + i * 2 + 1] = HEX_DIGITS[v & 0x0f];
            unchecked {
                ++i;
            }
        }
        return string(buf);
    }

    function _uintToString(uint256 value) private pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            unchecked {
                ++digits;
            }
            temp /= 10;
        }
        bytes memory buf = new bytes(digits);
        while (value != 0) {
            unchecked {
                --digits;
            }
            buf[digits] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        return string(buf);
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}

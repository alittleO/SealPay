// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {Sha512} from "../src/Sha512.sol";
import {Ed25519} from "../src/Ed25519.sol";
import {NearLogLightClient} from "../src/NearLogLightClient.sol";
import {ConfidentialInvoiceVault} from "../src/ConfidentialInvoiceVault.sol";

/// @dev Test-only subclass exposing root injection for synthetic multi-leaf Merkle tests
///      (production NearLogLightClient only accepts Witness Ed25519-signed checkpoints).
contract TestableLightClient is NearLogLightClient {
    function setTestRoot(uint64 treeSize, bytes32 rootHash) external {
        roots[treeSize] = rootHash;
        if (treeSize > latestTreeSize) {
            latestTreeSize = treeSize;
            latestRoot = rootHash;
        }
    }
}

contract SealPayTest is Test {
    TestableLightClient internal lightClient;
    ConfidentialInvoiceVault internal vault;

    // Real mainnet golden vector captured 2026-12-30 from GET https://api.agentsonintents.com/tee/witness
    string internal constant REAL_NONCE =
        "de83984700f6399689e862a744eddb30d6c66182712b753db3b1497acf9c7811";
    uint64 internal constant REAL_TREE_SIZE = 23974;
    bytes32 internal constant REAL_ROOT =
        0x8f4fe3cf3fdc6292734630d4df1cf5261633fe7a2c99b64e807370fa1d8f60cd;
    bytes32 internal constant REAL_SIG_R =
        0xa9a5c0e220dff26cc396b125abd99908ccaa559594668af5a67136a07dbf2a5e;
    bytes32 internal constant REAL_SIG_S =
        0xf619e1b9a45727d184b0ae26b0b7925cb4c9f8c3f985330a47780944cce58203;

    string internal constant BSC_USDT =
        "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near";
    address internal constant MERCHANT = address(0x1111111111111111111111111111111111111111);

    function setUp() public {
        lightClient = new TestableLightClient();
        vault = new ConfidentialInvoiceVault(address(lightClient));
    }

    // -------------------------------------------------------------------------
    // 1. SHA-512 NIST Vectors
    // -------------------------------------------------------------------------
    function test_Sha512_NISTVectors() public pure {
        (bytes32 h0, bytes32 h1) = Sha512.hash("");
        assertEq(h0, 0xcf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce);
        assertEq(h1, 0x47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e);

        (h0, h1) = Sha512.hash("abc");
        assertEq(h0, 0xddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a);
        assertEq(h1, 0x2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f);

        // Multi-block NIST vector (112 bytes -> 2 blocks after 0x80 + 16-byte length)
        (h0, h1) = Sha512.hash(
            "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"
        );
        assertEq(h0, 0x8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018);
        assertEq(h1, 0x501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909);
    }

    // -------------------------------------------------------------------------
    // 2. RFC 8032 Ed25519 Strict Verification + Real NEAR Witness Mainnet Vector
    // -------------------------------------------------------------------------
    function test_Ed25519_RFC8032_Vectors() public view {
        // RFC 8032 Test 1 (empty message)
        bytes32 pk1 = 0xd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a;
        bytes32 r1 = 0xe5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155;
        bytes32 s1 = 0x5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b;
        assertTrue(Ed25519.verify(pk1, r1, s1, ""));

        // Tampered message must fail
        assertFalse(Ed25519.verify(pk1, r1, s1, hex"00"));

        // RFC 8032 Test 2 (message = 0x72)
        bytes32 pk2 = 0x3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c;
        bytes32 r2 = 0x92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da;
        bytes32 s2 = 0x085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00;
        assertTrue(Ed25519.verify(pk2, r2, s2, hex"72"));

        // Malleability check: S >= L must fail strictly
        bytes32 badS = 0xff00000000000000000000000000000000000000000000000000000000000010;
        assertFalse(Ed25519.verify(pk2, r2, badS, hex"72"));
    }

    function test_RealMainnet_NearWitnessCheckpoint_Accepted() public {
        uint256 gasBefore = gasleft();
        bytes32 stored = lightClient.submitWitnessCheckpoint(
            REAL_NONCE,
            REAL_TREE_SIZE,
            REAL_ROOT,
            REAL_SIG_R,
            REAL_SIG_S
        );
        uint256 gasUsed = gasBefore - gasleft();
        console2.log("Real NEAR Witness checkpoint verify+store gas:", gasUsed);

        assertEq(stored, REAL_ROOT);
        assertEq(lightClient.roots(REAL_TREE_SIZE), REAL_ROOT);
        assertEq(lightClient.latestTreeSize(), REAL_TREE_SIZE);
        assertEq(lightClient.latestRoot(), REAL_ROOT);
        assertEq(lightClient.checkpointCount(), 1);

        // Idempotent resubmission succeeds cleanly
        assertEq(
            lightClient.submitWitnessCheckpoint(
                REAL_NONCE,
                REAL_TREE_SIZE,
                REAL_ROOT,
                REAL_SIG_R,
                REAL_SIG_S
            ),
            REAL_ROOT
        );

        // Conflicting root at same treeSize triggers equivocation defense
        bytes32 forgedRoot = bytes32(uint256(REAL_ROOT) ^ 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                NearLogLightClient.EquivocationDetected.selector,
                REAL_TREE_SIZE,
                REAL_ROOT,
                forgedRoot
            )
        );
        lightClient.submitWitnessCheckpoint(
            REAL_NONCE,
            REAL_TREE_SIZE,
            forgedRoot,
            REAL_SIG_R,
            REAL_SIG_S
        );
    }

    function test_RealMainnet_WitnessSignatureTamperRejected() public {
        // Flip 1 bit in sigR
        vm.expectRevert(NearLogLightClient.InvalidWitnessSignature.selector);
        lightClient.submitWitnessCheckpoint(
            REAL_NONCE,
            REAL_TREE_SIZE,
            REAL_ROOT,
            bytes32(uint256(REAL_SIG_R) ^ 1),
            REAL_SIG_S
        );

        // Wrong treeSize
        vm.expectRevert(NearLogLightClient.InvalidWitnessSignature.selector);
        lightClient.submitWitnessCheckpoint(
            REAL_NONCE,
            REAL_TREE_SIZE + 1,
            REAL_ROOT,
            REAL_SIG_R,
            REAL_SIG_S
        );
    }

    // -------------------------------------------------------------------------
    // 3. RFC 6962 Inclusion & Consistency Proof Verification (Multi-size Tree)
    // -------------------------------------------------------------------------
    function test_RFC6962_InclusionAndConsistency_7Leaves() public {
        bytes32[7] memory l;
        for (uint256 i = 0; i < 7; i++) {
            l[i] = sha256(abi.encodePacked(bytes1(0x00), sha256(abi.encodePacked("leaf-", i))));
        }

        // Level 1 pairs
        bytes32 n01 = _node(l[0], l[1]);
        bytes32 n23 = _node(l[2], l[3]);
        bytes32 n45 = _node(l[4], l[5]);
        // Level 2
        bytes32 n03 = _node(n01, n23);
        bytes32 n46 = _node(n45, l[6]);
        // Root of 7 leaves
        bytes32 root7 = _node(n03, n46);
        // Root of 5 leaves = node(n03, l[4])
        bytes32 root5 = _node(n03, l[4]);
        // Root of 4 leaves = n03
        bytes32 root4 = n03;

        lightClient.setTestRoot(4, root4);
        lightClient.setTestRoot(5, root5);
        lightClient.setTestRoot(7, root7);

        // Index 6 in size 7: inner = 0, border = 2 -> proof = [n45, n03] (both left siblings!)
        bytes32[] memory p6 = new bytes32[](2);
        p6[0] = n45;
        p6[1] = n03;
        assertTrue(lightClient.verifyInclusion(7, 6, l[6], p6));

        // Index 5 in size 7: inner = 1 (bit0=1 -> left sibling l[4]), border = 1? Wait:
        // 5 ^ 6 = 3 (binary 11) -> inner = 2 (siblings l[4], l[6]), border = 1 (n03)
        bytes32[] memory p5 = new bytes32[](3);
        p5[0] = l[4];
        p5[1] = l[6];
        p5[2] = n03;
        assertTrue(lightClient.verifyInclusion(7, 5, l[5], p5));

        // Index 2 in size 7: 2 ^ 6 = 4 -> inner = 3 (siblings l[3], n01, n46), border = 0
        bytes32[] memory p2 = new bytes32[](3);
        p2[0] = l[3];
        p2[1] = n01;
        p2[2] = n46;
        assertTrue(lightClient.verifyInclusion(7, 2, l[2], p2));

        // Consistency 4 -> 7: oldSize=4 is power of 2 -> start=0, proof=[n46]
        bytes32[] memory c47 = new bytes32[](1);
        c47[0] = n46;
        assertTrue(lightClient.verifyConsistency(4, 7, c47));

        // Consistency 5 -> 7: proof=[l[4], l[5], l[6], n03]
        bytes32[] memory c57 = new bytes32[](4);
        c57[0] = l[4];
        c57[1] = l[5];
        c57[2] = l[6];
        c57[3] = n03;
        assertTrue(lightClient.verifyConsistency(5, 7, c57));
    }

    // -------------------------------------------------------------------------
    // 4. End-to-End Payer-Anonymous Invoice Settlement & Adversarial Tests
    // -------------------------------------------------------------------------
    function test_ExactOutputBscWithdraw_SettleAndAntiReplay() public {
        bytes32 termsHash = keccak256("Q4-Design-Deliverable-Invoice-001");

        vm.prank(MERCHANT);
        uint256 invoiceId = vault.createInvoice(
            termsHash,
            "", // defaults to lowercase MERCHANT address
            BSC_USDT,
            "2000000000000000000", // exact 2.00 USDT
            "bsc",
            true, // exactOutput = true
            0
        );

        ConfidentialInvoiceVault.Invoice memory inv = vault.getInvoice(invoiceId);
        assertEq(inv.merchant, MERCHANT);
        assertEq(inv.expectedRecipient, "0x1111111111111111111111111111111111111111");

        bytes memory termsBytes = abi.encodePacked(
            '{"amount_out":"2000000000000000000","asset":"',
            BSC_USDT,
            '","chain":"bsc","confidential":true,"destination_tx_hash":"0xabc123def456","max_amount_in":"2050000000000000000","recipient":"0x1111111111111111111111111111111111111111","reference":"',
            inv.expectedReference,
            '","type":"withdraw"}'
        );

        ConfidentialInvoiceVault.ReceiptProof memory rp = _commitSingleLeafReceipt(
            100,
            "2026-12-30T08:00:00.000Z",
            "op_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
            termsBytes
        );

        // Anyone (e.g., merchant or permissionless relayer) can settle without exposing payer!
        uint256 gasBefore = gasleft();
        vault.settleWithReceipt(invoiceId, rp);
        console2.log("Invoice settleWithReceipt gas:", gasBefore - gasleft());

        ConfidentialInvoiceVault.Invoice memory settled = vault.getInvoice(invoiceId);
        assertTrue(settled.settled);
        assertEq(settled.settlementHash, "0xabc123def456");
        assertEq(settled.settledLeafIndex, 2);
        assertTrue(vault.usedReceipts(keccak256(bytes(rp.correlationId))));

        // 审计接口允许复核历史回执，三个篡改分支必须抵达证明校验；写接口仍拒绝重放。
        vault.auditReceiptForInvoice(invoiceId, rp);
        vm.expectRevert(abi.encodeWithSelector(ConfidentialInvoiceVault.InvoiceAlreadySettled.selector, invoiceId));
        vault.settleWithReceipt(invoiceId, rp);
        for (uint256 i; i < 3; ++i) {
            bytes memory modified = bytes.concat(termsBytes);
            // 分别修改金额、收款人和隐私标记的原始字节。
            bytes memory marker = i == 0 ? bytes('"amount_out":"') : i == 1 ? bytes('"recipient":"0x') : bytes('"confidential":');
            for (uint256 j; j + marker.length < modified.length; ++j) {
                uint256 k;
                while (k < marker.length && marker[k] == modified[j+k]) ++k;
                if (k == marker.length) { modified[j+k] = i == 2 ? bytes1("f") : bytes1("9"); break; }
            }
            rp.termsBytes = modified;
            vm.expectPartialRevert(ConfidentialInvoiceVault.InvalidMerkleProof.selector);
            vault.auditReceiptForInvoice(invoiceId, rp);
        }
        rp.termsBytes = termsBytes;

        // Replay attack on a second invoice with same correlationId must revert ReceiptAlreadyUsed
        vm.prank(MERCHANT);
        uint256 invoice2 = vault.createInvoice(
            termsHash,
            "",
            BSC_USDT,
            "2000000000000000000",
            "bsc",
            true,
            0
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                ConfidentialInvoiceVault.ReceiptAlreadyUsed.selector,
                keccak256(bytes(rp.correlationId))
            )
        );
        vault.settleWithReceipt(invoice2, rp);
    }

    function test_AdversarialTamperAndModeViolationsRejected() public {
        bytes32 termsHash = keccak256("Adversarial-Test");
        vm.prank(MERCHANT);
        uint256 invoiceId = vault.createInvoice(
            termsHash,
            "",
            BSC_USDT,
            "2000000000000000000",
            "bsc",
            true,
            0
        );
        ConfidentialInvoiceVault.Invoice memory inv = vault.getInvoice(invoiceId);

        // A. Exact-input withdraw masquerading with amount + amount_out (no max_amount_in) -> MUST REVERT!
        bytes memory exactInputFake = abi.encodePacked(
            '{"amount":"2010000000000000000","amount_out":"2000000000000000000","asset":"',
            BSC_USDT,
            '","chain":"bsc","confidential":true,"destination_tx_hash":"0xdead","recipient":"0x1111111111111111111111111111111111111111","reference":"',
            inv.expectedReference,
            '","type":"withdraw"}'
        );
        ConfidentialInvoiceVault.ReceiptProof memory rpA = _commitSingleLeafReceipt(
            201,
            "2026-12-30T08:01:00.000Z",
            "op_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
            exactInputFake
        );
        vm.expectRevert(ConfidentialInvoiceVault.ExactOutputModeViolation.selector);
        vault.settleWithReceipt(invoiceId, rpA);

        // B. confidential:false -> MUST REVERT ConfidentialityRequired
        bytes memory nonConf = abi.encodePacked(
            '{"amount_out":"2000000000000000000","asset":"',
            BSC_USDT,
            '","chain":"bsc","confidential":false,"destination_tx_hash":"0xdead","max_amount_in":"2050000000000000000","recipient":"0x1111111111111111111111111111111111111111","reference":"',
            inv.expectedReference,
            '","type":"withdraw"}'
        );
        ConfidentialInvoiceVault.ReceiptProof memory rpB = _commitSingleLeafReceipt(
            202,
            "2026-12-30T08:02:00.000Z",
            "op_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
            nonConf
        );
        vm.expectRevert(ConfidentialInvoiceVault.ConfidentialityRequired.selector);
        vault.settleWithReceipt(invoiceId, rpB);

        // C. Short-paid amount_out -> MUST REVERT AmountMismatch
        bytes memory shortPaid = abi.encodePacked(
            '{"amount_out":"1999999999999999999","asset":"',
            BSC_USDT,
            '","chain":"bsc","confidential":true,"destination_tx_hash":"0xdead","max_amount_in":"2050000000000000000","recipient":"0x1111111111111111111111111111111111111111","reference":"',
            inv.expectedReference,
            '","type":"withdraw"}'
        );
        ConfidentialInvoiceVault.ReceiptProof memory rpC = _commitSingleLeafReceipt(
            203,
            "2026-12-30T08:03:00.000Z",
            "op_DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
            shortPaid
        );
        vm.expectRevert(ConfidentialInvoiceVault.AmountMismatch.selector);
        vault.settleWithReceipt(invoiceId, rpC);

        // D. Duplicate JSON key injection -> MUST REVERT DuplicateJsonKey
        bytes memory dupKey = abi.encodePacked(
            '{"amount_out":"100","amount_out":"2000000000000000000","asset":"',
            BSC_USDT,
            '","chain":"bsc","confidential":true,"destination_tx_hash":"0xdead","max_amount_in":"2050000000000000000","recipient":"0x1111111111111111111111111111111111111111","reference":"',
            inv.expectedReference,
            '","type":"withdraw"}'
        );
        ConfidentialInvoiceVault.ReceiptProof memory rpD = _commitSingleLeafReceipt(
            204,
            "2026-12-30T08:04:00.000Z",
            "op_EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
            dupKey
        );
        vm.expectRevert(ConfidentialInvoiceVault.DuplicateJsonKey.selector);
        vault.settleWithReceipt(invoiceId, rpD);

        // E. Tampered termsBytes without matching Merkle proof -> MUST REVERT InvalidMerkleProof
        rpC.termsBytes = abi.encodePacked(
            '{"amount_out":"2000000000000000000","asset":"',
            BSC_USDT,
            '","chain":"bsc","confidential":true,"destination_tx_hash":"0xdead","max_amount_in":"2050000000000000000","recipient":"0x1111111111111111111111111111111111111111","reference":"',
            inv.expectedReference,
            '","type":"withdraw"}'
        );
        vm.expectRevert(); // InvalidMerkleProof
        vault.settleWithReceipt(invoiceId, rpC);
    }

    function test_ConfidentialInternalTransfer_Settlement() public {
        bytes32 termsHash = keccak256("Private-Shard-Transfer-Invoice");
        vm.prank(MERCHANT);
        uint256 invoiceId = vault.createInvoice(
            termsHash,
            "merchant.near",
            BSC_USDT,
            "1500000000000000000",
            "", // empty chain = Private Shard internal transfer
            false,
            0
        );
        ConfidentialInvoiceVault.Invoice memory inv = vault.getInvoice(invoiceId);

        bytes memory termsBytes = abi.encodePacked(
            '{"amount":"1500000000000000000","asset":"',
            BSC_USDT,
            '","confidential":true,"intent_hash":"6y3k7r2m9p8q","recipient":"merchant.near","reference":"',
            inv.expectedReference,
            '","type":"transfer"}'
        );

        ConfidentialInvoiceVault.ReceiptProof memory rp = _commitSingleLeafReceipt(
            301,
            "2026-12-30T08:10:00.000Z",
            "op_FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
            "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
            termsBytes
        );

        vault.settleWithReceipt(invoiceId, rp);
        ConfidentialInvoiceVault.Invoice memory settled = vault.getInvoice(invoiceId);
        assertTrue(settled.settled);
        assertEq(settled.settlementHash, "6y3k7r2m9p8q");
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------
    function _node(bytes32 left, bytes32 right) private pure returns (bytes32) {
        return sha256(abi.encodePacked(bytes1(0x01), left, right));
    }

    /// @dev Builds a valid 3-leaf RFC 6962 tree with target receipt at leafIndex=2 and registers root.
    function _commitSingleLeafReceipt(
        uint64 treeSizeTag,
        string memory createdAt,
        string memory correlationId,
        string memory saltBase64,
        bytes memory termsBytes
    ) private returns (ConfidentialInvoiceVault.ReceiptProof memory rp) {
        (bytes32 targetLeaf, , ) = vault.computeReceiptLeafHash(
            createdAt,
            correlationId,
            saltBase64,
            termsBytes
        );
        bytes32 l0 = sha256(abi.encodePacked(bytes1(0x00), sha256(abi.encodePacked("pad0", treeSizeTag))));
        bytes32 l1 = sha256(abi.encodePacked(bytes1(0x00), sha256(abi.encodePacked("pad1", treeSizeTag))));
        bytes32 n01 = _node(l0, l1);
        bytes32 root3 = _node(n01, targetLeaf);

        // Use treeSize = 3 (with index 2 -> inner = 0, border = 1 -> proof = [n01])
        lightClient.setTestRoot(3, root3);

        bytes32[] memory proof = new bytes32[](1);
        proof[0] = n01;

        rp = ConfidentialInvoiceVault.ReceiptProof({
            treeSize: 3,
            leafIndex: 2,
            inclusionProof: proof,
            createdAt: createdAt,
            correlationId: correlationId,
            saltBase64: saltBase64,
            termsBytes: termsBytes
        });
    }
}

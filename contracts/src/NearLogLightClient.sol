// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ed25519} from "./Ed25519.sol";

/// @title NearLogLightClient
/// @notice On-chain verifier for NEAR Intents Agent API Witnessed Transparency Log checkpoints
///         (C2SP witness envelope signed by pinned Ed25519 Witness key) and RFC 6962 Merkle proofs.
contract NearLogLightClient {
    /// @notice Pinned, non-rotating NEAR Intents Agent API Witness Ed25519 public key.
    bytes32 public constant WITNESS_PUBLIC_KEY =
        0x598165a18b588f504e159c0e2573d73983ae22bf15cf80d36902276d63a11101;

    /// @notice Expected transparency log origin string.
    string public constant LOG_ORIGIN = "api.agentsonintents.com/log";

    /// @notice Exact domain separation prefix signed by the checkpoint witness.
    bytes public constant WITNESS_DOMAIN = "naa-checkpoint-witness/v1/response\n";

    /// @notice SHA-256 of empty bytes, mandatory root when treeSize == 0.
    bytes32 public constant EMPTY_ROOT =
        0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855;

    bytes private constant BASE64_TABLE =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    /// @notice Verified Merkle roots indexed by treeSize.
    mapping(uint64 => bytes32) public roots;

    /// @notice Highest verified treeSize observed so far.
    uint64 public latestTreeSize;

    /// @notice Verified root corresponding to `latestTreeSize`.
    bytes32 public latestRoot;

    /// @notice Number of distinct verified checkpoints stored.
    uint256 public checkpointCount;

    event CheckpointAccepted(
        uint64 indexed treeSize,
        bytes32 indexed rootHash,
        string nonceHex,
        address indexed submitter
    );

    error InvalidNonce();
    error InvalidEmptyRoot();
    error InvalidWitnessSignature();
    error EquivocationDetected(uint64 treeSize, bytes32 existingRoot, bytes32 conflictingRoot);
    error IndexOutOfBounds(uint64 leafIndex, uint64 treeSize);
    error WrongProofLength(uint256 provided, uint256 expected);
    error UnknownCheckpoint(uint64 treeSize);
    error InvalidConsistencyRange(uint64 oldSize, uint64 newSize);

    /// @notice Permissionlessly verifies and stores a NEAR Agent API Witness checkpoint.
    /// @dev Reconstructs the exact JSON payload signed under `WITNESS_DOMAIN` with canonical
    ///      base64 encoding of `rootHash`, preventing any JSON injection or origin spoofing.
    function submitWitnessCheckpoint(
        string calldata nonceHex,
        uint64 treeSize,
        bytes32 rootHash,
        bytes32 sigR,
        bytes32 sigS
    ) external returns (bytes32) {
        _validateLowerHex64(nonceHex);
        if (treeSize == 0 && rootHash != EMPTY_ROOT) revert InvalidEmptyRoot();

        bytes32 existing = roots[treeSize];
        if (existing != bytes32(0)) {
            if (existing != rootHash) {
                revert EquivocationDetected(treeSize, existing, rootHash);
            }
            return existing;
        }

        bytes memory signingInput = buildWitnessSigningInput(nonceHex, treeSize, rootHash);
        if (!Ed25519.verify(WITNESS_PUBLIC_KEY, sigR, sigS, signingInput)) {
            revert InvalidWitnessSignature();
        }

        roots[treeSize] = rootHash;
        unchecked {
            ++checkpointCount;
        }
        if (treeSize > latestTreeSize || (treeSize == 0 && checkpointCount == 1)) {
            latestTreeSize = treeSize;
            latestRoot = rootHash;
        }

        emit CheckpointAccepted(treeSize, rootHash, nonceHex, msg.sender);
        return rootHash;
    }

    /// @notice Reconstructs the exact bytes signed by the NEAR Witness for a given checkpoint.
    function buildWitnessSigningInput(
        string calldata nonceHex,
        uint64 treeSize,
        bytes32 rootHash
    ) public pure returns (bytes memory) {
        return abi.encodePacked(
            WITNESS_DOMAIN,
            '{"nonce":"',
            nonceHex,
            '","checkpoint":"api.agentsonintents.com/log\\n',
            _uint64ToString(treeSize),
            '\\n',
            _base64Encode32(rootHash),
            '\\n"}'
        );
    }

    /// @notice Computes the RFC 6962 Merkle root from a leaf hash and inclusion proof.
    // 与 NEAR Agent API SDK 的 rootFromInclusionProof 逐位一致：
    // leafHash = sha256(0x00 || sha256(utf8(opening)))
    function computeInclusionRoot(
        uint64 leafIndex,
        uint64 treeSize,
        bytes32 leafHash,
        bytes32[] calldata proof
    ) public pure returns (bytes32) {
        if (treeSize == 0 || leafIndex >= treeSize) {
            revert IndexOutOfBounds(leafIndex, treeSize);
        }

        (uint256 inner, uint256 border) = _decomposeInclusionProof(leafIndex, treeSize);
        uint256 expectedLen = inner + border;
        if (proof.length != expectedLen) {
            revert WrongProofLength(proof.length, expectedLen);
        }

        bytes32 h = leafHash;
        for (uint256 level = 0; level < inner; ) {
            if (((leafIndex >> level) & 1) == 0) {
                h = sha256(abi.encodePacked(bytes1(0x01), h, proof[level]));
            } else {
                h = sha256(abi.encodePacked(bytes1(0x01), proof[level], h));
            }
            unchecked {
                ++level;
            }
        }

        // All right-border siblings concatenate on the LEFT.
        for (uint256 i = inner; i < expectedLen; ) {
            h = sha256(abi.encodePacked(bytes1(0x01), proof[i], h));
            unchecked {
                ++i;
            }
        }

        return h;
    }

    /// @notice Checks whether `leafHash` at `leafIndex` is included in a stored verified checkpoint.
    function verifyInclusion(
        uint64 treeSize,
        uint64 leafIndex,
        bytes32 leafHash,
        bytes32[] calldata proof
    ) external view returns (bool) {
        bytes32 expectedRoot = roots[treeSize];
        if (expectedRoot == bytes32(0)) return false;
        return computeInclusionRoot(leafIndex, treeSize, leafHash, proof) == expectedRoot;
    }

    /// @notice Verifies RFC 6962 append-only consistency between two stored checkpoints.
    function verifyConsistency(
        uint64 oldSize,
        uint64 newSize,
        bytes32[] calldata proof
    ) external view returns (bool) {
        bytes32 root1 = roots[oldSize];
        bytes32 root2 = roots[newSize];
        if (root1 == bytes32(0)) revert UnknownCheckpoint(oldSize);
        if (root2 == bytes32(0)) revert UnknownCheckpoint(newSize);
        if (oldSize == 0 || oldSize > newSize) {
            revert InvalidConsistencyRange(oldSize, newSize);
        }
        if (oldSize == newSize) {
            return proof.length == 0 && root1 == root2;
        }

        (uint256 fork, uint256 border) = _decomposeInclusionProof(oldSize - 1, newSize);
        uint256 shift = _trailingZeros(oldSize);
        uint256 inner = fork - shift;
        uint256 start = (oldSize == (uint64(1) << uint64(shift))) ? 0 : 1;
        if (proof.length != start + inner + border) return false;

        bytes32 seed = start == 0 ? root1 : proof[0];
        uint64 mask = (oldSize - 1) >> shift;

        bytes32 hOld = seed;
        bytes32 hNew = seed;
        for (uint256 level = 0; level < inner; ) {
            bytes32 sibling = proof[start + level];
            if (((mask >> level) & 1) == 1) {
                hOld = sha256(abi.encodePacked(bytes1(0x01), sibling, hOld));
                hNew = sha256(abi.encodePacked(bytes1(0x01), sibling, hNew));
            } else {
                hNew = sha256(abi.encodePacked(bytes1(0x01), hNew, sibling));
            }
            unchecked {
                ++level;
            }
        }

        for (uint256 i = start + inner; i < proof.length; ) {
            bytes32 sibling = proof[i];
            hOld = sha256(abi.encodePacked(bytes1(0x01), sibling, hOld));
            hNew = sha256(abi.encodePacked(bytes1(0x01), sibling, hNew));
            unchecked {
                ++i;
            }
        }

        return hOld == root1 && hNew == root2;
    }

    function _decomposeInclusionProof(
        uint64 index,
        uint64 treeSize
    ) private pure returns (uint256 inner, uint256 border) {
        uint64 x = index ^ (treeSize - 1);
        while (x > 0) {
            x >>= 1;
            unchecked {
                ++inner;
            }
        }
        uint64 y = index >> inner;
        while (y > 0) {
            if ((y & 1) == 1) {
                unchecked {
                    ++border;
                }
            }
            y >>= 1;
        }
    }

    function _trailingZeros(uint64 x) private pure returns (uint256 tz) {
        while ((x & 1) == 0) {
            x >>= 1;
            unchecked {
                ++tz;
            }
        }
    }

    function _validateLowerHex64(string calldata s) private pure {
        bytes calldata b = bytes(s);
        if (b.length != 64) revert InvalidNonce();
        for (uint256 i = 0; i < 64; ) {
            bytes1 c = b[i];
            bool ok = (c >= 0x30 && c <= 0x39) || (c >= 0x61 && c <= 0x66);
            if (!ok) revert InvalidNonce();
            unchecked {
                ++i;
            }
        }
    }

    function _uint64ToString(uint64 value) private pure returns (string memory) {
        if (value == 0) return "0";
        uint64 temp = value;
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

    function _base64Encode32(bytes32 data) private pure returns (string memory) {
        bytes memory out = new bytes(44);
        bytes memory table = BASE64_TABLE;
        uint256 val = uint256(data);

        // First 30 bytes -> 10 groups of 3 bytes -> 40 Base64 chars
        for (uint256 g = 0; g < 10; ) {
            uint256 shift = (29 - g * 3) * 8;
            uint256 chunk = (val >> shift) & 0xffffff;
            uint256 o = g * 4;
            out[o] = table[(chunk >> 18) & 0x3f];
            out[o + 1] = table[(chunk >> 12) & 0x3f];
            out[o + 2] = table[(chunk >> 6) & 0x3f];
            out[o + 3] = table[chunk & 0x3f];
            unchecked {
                ++g;
            }
        }

        // Last 2 bytes (bytes 30 and 31) -> 3 Base64 chars + '='
        uint256 tail = val & 0xffff;
        out[40] = table[(tail >> 10) & 0x3f];
        out[41] = table[(tail >> 4) & 0x3f];
        out[42] = table[(tail & 0x0f) << 2];
        out[43] = "=";

        return string(out);
    }
}

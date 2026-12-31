// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Sha512} from "./Sha512.sol";

/// @title Ed25519
/// @notice Strict RFC 8032 (zip215 = false) Ed25519 signature verifier in pure Solidity using EVM modexp (0x05).
/// @dev Enforces canonical point encodings (y < p, x == 0 forbids sign == 1), canonical scalar S < L,
///      and the strict verification equation [S]B - [k]A == R using Shamir's simultaneous multiplication.
library Ed25519 {
    uint256 internal constant P = 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffed;
    uint256 internal constant L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3ed;
    uint256 internal constant D = 0x52036cee2b6ffe738cc740797779e89800700a4d4141d8ab75eb4dca135978a3;
    uint256 internal constant TWO_D = 0x2406d9dc56dffce7198e80f2eef3d13000e0149a8283b156ebd69b9426b2f159;
    uint256 internal constant SQRT_M1 = 0x2b8324804fc1df0b2b4d00993dfbd7a72f431806ad2fe478c4ee1b274a0ea0b0;
    uint256 internal constant P_PLUS_3_DIV_8 = 0x0ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe;

    uint256 internal constant BX = 0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51a;
    uint256 internal constant BY = 0x6666666666666666666666666666666666666666666666666666666666666658;
    uint256 internal constant BT = 0x67875f0fd78b766566ea4e8e64abe37d20f09f80775152f56dde8ab3a5b7dda3;

    struct ExtPoint {
        uint256 x;
        uint256 y;
        uint256 z;
        uint256 t;
    }

    /// @notice Verifies an Ed25519 signature strictly per RFC 8032 (zip215: false).
    /// @param publicKey 32-byte compressed Ed25519 public key A.
    /// @param r First 32 bytes of the 64-byte signature (compressed point R).
    /// @param s Last 32 bytes of the 64-byte signature (little-endian scalar S).
    /// @param message Arbitrary message bytes that were signed.
    function verify(
        bytes32 publicKey,
        bytes32 r,
        bytes32 s,
        bytes memory message
    ) internal view returns (bool) {
        // 1. Canonical scalar check: S < L
        uint256 scalarS = _leBytes32ToUint(s);
        if (scalarS >= L) return false;

        // 2. Strictly decode public key A and commitment point R
        (bool okA, uint256 ax, uint256 ay) = _decodePoint(publicKey);
        if (!okA) return false;
        (bool okR, uint256 rx, uint256 ry) = _decodePoint(r);
        if (!okR) return false;

        // 3. Compute k = SHA-512(R || A || message) mod L (little-endian)
        (bytes32 h0, bytes32 h1) = Sha512.hash(abi.encodePacked(r, publicKey, message));
        uint256 lo = _leBytes32ToUint(h0);
        uint256 hi = _leBytes32ToUint(h1);
        uint256 two256ModL = mulmod(uint256(1) << 128, uint256(1) << 128, L);
        uint256 k = addmod(lo % L, mulmod(hi % L, two256ModL, L), L);

        // 4. Verify [S]B + [k](-A) == R via Shamir's trick
        // Negating twisted Edwards point (x, y) is (-x, y), with t = (-x)*y = -x*y.
        uint256 negAx = ax == 0 ? 0 : P - ax;
        uint256 negAt = mulmod(negAx, ay, P);

        ExtPoint memory base = ExtPoint(BX, BY, 1, BT);
        ExtPoint memory negA = ExtPoint(negAx, ay, 1, negAt);
        ExtPoint memory basePlusNegA = _add(base, negA);

        ExtPoint memory acc = ExtPoint(0, 1, 1, 0);
        for (uint256 i = 256; i > 0; ) {
            unchecked {
                --i;
            }
            acc = _double(acc);
            uint256 sBit = (scalarS >> i) & 1;
            uint256 kBit = (k >> i) & 1;
            if (sBit == 1 && kBit == 1) {
                acc = _add(acc, basePlusNegA);
            } else if (sBit == 1) {
                acc = _add(acc, base);
            } else if (kBit == 1) {
                acc = _add(acc, negA);
            }
        }

        // Compare projective acc == (rx, ry, 1)
        return mulmod(rx, acc.z, P) == acc.x && mulmod(ry, acc.z, P) == acc.y;
    }

    function _decodePoint(bytes32 encoded) private view returns (bool ok, uint256 x, uint256 y) {
        uint256 v = _leBytes32ToUint(encoded);
        uint256 sign = v >> 255;
        y = v & ((uint256(1) << 255) - 1);
        // Strict canonical encoding check: y < p
        if (y >= P) return (false, 0, 0);

        uint256 y2 = mulmod(y, y, P);
        uint256 u = addmod(y2, P - 1, P); // y^2 - 1 mod p
        uint256 denom = addmod(mulmod(D, y2, P), 1, P); // d*y^2 + 1 mod p
        if (denom == 0) return (false, 0, 0);

        // x^2 = u / denom mod p
        uint256 denomInv = _modExp(denom, P - 2, P);
        uint256 x2 = mulmod(u, denomInv, P);
        if (x2 == 0) {
            if (sign == 1) return (false, 0, 0); // strict: -0 forbidden
            return (true, 0, y);
        }

        // Since p = 5 (mod 8), candidate root is x2^((p+3)/8) mod p
        uint256 cand = _modExp(x2, P_PLUS_3_DIV_8, P);
        uint256 cand2 = mulmod(cand, cand, P);
        if (cand2 != x2) {
            if (cand2 != P - x2) return (false, 0, 0);
            cand = mulmod(cand, SQRT_M1, P);
            if (mulmod(cand, cand, P) != x2) return (false, 0, 0);
        }

        if ((cand & 1) != sign) {
            cand = P - cand;
        }
        return (true, cand, y);
    }

    function _add(ExtPoint memory p1, ExtPoint memory p2) private pure returns (ExtPoint memory res) {
        uint256 a = mulmod(addmod(p1.y, P - p1.x, P), addmod(p2.y, P - p2.x, P), P);
        uint256 b = mulmod(addmod(p1.y, p1.x, P), addmod(p2.y, p2.x, P), P);
        uint256 c = mulmod(mulmod(p1.t, TWO_D, P), p2.t, P);
        uint256 d = mulmod(2, mulmod(p1.z, p2.z, P), P);
        uint256 e = addmod(b, P - a, P);
        uint256 f = addmod(d, P - c, P);
        uint256 g = addmod(d, c, P);
        uint256 h = addmod(b, a, P);

        res.x = mulmod(e, f, P);
        res.y = mulmod(g, h, P);
        res.t = mulmod(e, h, P);
        res.z = mulmod(f, g, P);
    }

    function _double(ExtPoint memory p1) private pure returns (ExtPoint memory res) {
        uint256 a = mulmod(p1.x, p1.x, P);
        uint256 b = mulmod(p1.y, p1.y, P);
        uint256 c = mulmod(2, mulmod(p1.z, p1.z, P), P);
        uint256 h = addmod(a, b, P);
        uint256 xy = addmod(p1.x, p1.y, P);
        uint256 e = addmod(h, P - mulmod(xy, xy, P), P);
        uint256 g = addmod(a, P - b, P);
        uint256 f = addmod(c, g, P);

        res.x = mulmod(e, f, P);
        res.y = mulmod(g, h, P);
        res.t = mulmod(e, h, P);
        res.z = mulmod(f, g, P);
    }

    function _leBytes32ToUint(bytes32 b) private pure returns (uint256 v) {
        uint256 x = uint256(b);
        for (uint256 i = 0; i < 32; ) {
            v = (v << 8) | (x & 0xff);
            x >>= 8;
            unchecked {
                ++i;
            }
        }
    }

    function _modExp(uint256 base, uint256 exponent, uint256 modulus) private view returns (uint256 result) {
        // 调用 EVM 0x05 modexp 预编译合约（memory-safe，不修改 free memory pointer 之外的内存）
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            mstore(ptr, 0x20)
            mstore(add(ptr, 0x20), 0x20)
            mstore(add(ptr, 0x40), 0x20)
            mstore(add(ptr, 0x60), base)
            mstore(add(ptr, 0x80), exponent)
            mstore(add(ptr, 0xa0), modulus)
            if iszero(staticcall(gas(), 0x05, ptr, 0xc0, ptr, 0x20)) {
                revert(0, 0)
            }
            result := mload(ptr)
        }
    }
}

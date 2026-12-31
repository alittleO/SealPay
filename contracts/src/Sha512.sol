// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title Sha512
/// @notice Pure Solidity FIPS 180-4 SHA-512 implementation used for RFC 8032 Ed25519 verification.
library Sha512 {
    /// @notice Computes the 64-byte SHA-512 digest of `message` and returns (high32, low32).
    function hash(bytes memory message) internal pure returns (bytes32 h0, bytes32 h1) {
        uint64[8] memory H = [
            uint64(0x6a09e667f3bcc908),
            uint64(0xbb67ae8584caa73b),
            uint64(0x3c6ef372fe94f82b),
            uint64(0xa54ff53a5f1d36f1),
            uint64(0x510e527fade682d1),
            uint64(0x9b05688c2b3e6c1f),
            uint64(0x1f83d9abfb41bd6b),
            uint64(0x5be0cd19137e2179)
        ];

        uint64[80] memory K = _constants();
        uint256 msgLen = message.length;
        // Total padded length: multiple of 128 bytes with 0x80 + >=0 zero bytes + 16-byte bit length
        uint256 paddedLen = ((msgLen + 17 + 127) / 128) * 128;
        bytes memory padded = new bytes(paddedLen);

        // 将消息复制到补齐缓冲区（memory-safe 复制）
        uint256 fullWords = msgLen / 32;
        for (uint256 i = 0; i < fullWords; ) {
            assembly ("memory-safe") {
                let off := mul(i, 32)
                mstore(add(add(padded, 32), off), mload(add(add(message, 32), off)))
            }
            unchecked {
                ++i;
            }
        }
        for (uint256 i = fullWords * 32; i < msgLen; ) {
            padded[i] = message[i];
            unchecked {
                ++i;
            }
        }

        // 追加 0x80 结束标记
        padded[msgLen] = 0x80;

        // 末尾 16 字节写入大端 128 位消息比特长度
        uint64 bitLen = uint64(msgLen * 8);
        for (uint256 i = 0; i < 8; ) {
            padded[paddedLen - 1 - i] = bytes1(uint8(bitLen >> (i * 8)));
            unchecked {
                ++i;
            }
        }

        for (uint256 offset = 0; offset < paddedLen; offset += 128) {
            _compressBlock(H, K, padded, offset);
        }

        h0 = bytes32(
            (uint256(H[0]) << 192) | (uint256(H[1]) << 128) | (uint256(H[2]) << 64) | uint256(H[3])
        );
        h1 = bytes32(
            (uint256(H[4]) << 192) | (uint256(H[5]) << 128) | (uint256(H[6]) << 64) | uint256(H[7])
        );
    }

    // 单块 1024-bit SHA-512 压缩函数（独立拆出以消除栈深限制）
    function _compressBlock(
        uint64[8] memory H,
        uint64[80] memory K,
        bytes memory padded,
        uint256 offset
    ) private pure {
        uint64[80] memory W;
        for (uint256 i = 0; i < 16; ) {
            uint256 pos = offset + i * 8;
            uint64 word;
            assembly ("memory-safe") {
                word := shr(192, mload(add(add(padded, 32), pos)))
            }
            W[i] = word;
            unchecked {
                ++i;
            }
        }

        for (uint256 i = 16; i < 80; ) {
            unchecked {
                uint64 w15 = W[i - 15];
                uint64 s0 = _rotr(w15, 1) ^ _rotr(w15, 8) ^ (w15 >> 7);
                uint64 w2 = W[i - 2];
                uint64 s1 = _rotr(w2, 19) ^ _rotr(w2, 61) ^ (w2 >> 6);
                W[i] = W[i - 16] + s0 + W[i - 7] + s1;
                ++i;
            }
        }

        uint64 a = H[0];
        uint64 b = H[1];
        uint64 c = H[2];
        uint64 d = H[3];
        uint64 e = H[4];
        uint64 f = H[5];
        uint64 g = H[6];
        uint64 h = H[7];

        for (uint256 i = 0; i < 80; ) {
            unchecked {
                uint64 S1 = _rotr(e, 14) ^ _rotr(e, 18) ^ _rotr(e, 41);
                uint64 ch = (e & f) ^ ((~e) & g);
                uint64 temp1 = h + S1 + ch + K[i] + W[i];
                uint64 S0 = _rotr(a, 28) ^ _rotr(a, 34) ^ _rotr(a, 39);
                uint64 maj = (a & b) ^ (a & c) ^ (b & c);
                uint64 temp2 = S0 + maj;

                h = g;
                g = f;
                f = e;
                e = d + temp1;
                d = c;
                c = b;
                b = a;
                a = temp1 + temp2;
                ++i;
            }
        }

        unchecked {
            H[0] += a;
            H[1] += b;
            H[2] += c;
            H[3] += d;
            H[4] += e;
            H[5] += f;
            H[6] += g;
            H[7] += h;
        }
    }

    function _rotr(uint64 x, uint64 n) private pure returns (uint64) {
        unchecked {
            return (x >> n) | (x << (64 - n));
        }
    }

    function _constants() private pure returns (uint64[80] memory K) {
        K[0] = 0x428a2f98d728ae22;
        K[1] = 0x7137449123ef65cd;
        K[2] = 0xb5c0fbcfec4d3b2f;
        K[3] = 0xe9b5dba58189dbbc;
        K[4] = 0x3956c25bf348b538;
        K[5] = 0x59f111f1b605d019;
        K[6] = 0x923f82a4af194f9b;
        K[7] = 0xab1c5ed5da6d8118;
        K[8] = 0xd807aa98a3030242;
        K[9] = 0x12835b0145706fbe;
        K[10] = 0x243185be4ee4b28c;
        K[11] = 0x550c7dc3d5ffb4e2;
        K[12] = 0x72be5d74f27b896f;
        K[13] = 0x80deb1fe3b1696b1;
        K[14] = 0x9bdc06a725c71235;
        K[15] = 0xc19bf174cf692694;
        K[16] = 0xe49b69c19ef14ad2;
        K[17] = 0xefbe4786384f25e3;
        K[18] = 0x0fc19dc68b8cd5b5;
        K[19] = 0x240ca1cc77ac9c65;
        K[20] = 0x2de92c6f592b0275;
        K[21] = 0x4a7484aa6ea6e483;
        K[22] = 0x5cb0a9dcbd41fbd4;
        K[23] = 0x76f988da831153b5;
        K[24] = 0x983e5152ee66dfab;
        K[25] = 0xa831c66d2db43210;
        K[26] = 0xb00327c898fb213f;
        K[27] = 0xbf597fc7beef0ee4;
        K[28] = 0xc6e00bf33da88fc2;
        K[29] = 0xd5a79147930aa725;
        K[30] = 0x06ca6351e003826f;
        K[31] = 0x142929670a0e6e70;
        K[32] = 0x27b70a8546d22ffc;
        K[33] = 0x2e1b21385c26c926;
        K[34] = 0x4d2c6dfc5ac42aed;
        K[35] = 0x53380d139d95b3df;
        K[36] = 0x650a73548baf63de;
        K[37] = 0x766a0abb3c77b2a8;
        K[38] = 0x81c2c92e47edaee6;
        K[39] = 0x92722c851482353b;
        K[40] = 0xa2bfe8a14cf10364;
        K[41] = 0xa81a664bbc423001;
        K[42] = 0xc24b8b70d0f89791;
        K[43] = 0xc76c51a30654be30;
        K[44] = 0xd192e819d6ef5218;
        K[45] = 0xd69906245565a910;
        K[46] = 0xf40e35855771202a;
        K[47] = 0x106aa07032bbd1b8;
        K[48] = 0x19a4c116b8d2d0c8;
        K[49] = 0x1e376c085141ab53;
        K[50] = 0x2748774cdf8eeb99;
        K[51] = 0x34b0bcb5e19b48a8;
        K[52] = 0x391c0cb3c5c95a63;
        K[53] = 0x4ed8aa4ae3418acb;
        K[54] = 0x5b9cca4f7763e373;
        K[55] = 0x682e6ff3d6b2b8a3;
        K[56] = 0x748f82ee5defb2fc;
        K[57] = 0x78a5636f43172f60;
        K[58] = 0x84c87814a1f0ab72;
        K[59] = 0x8cc702081a6439ec;
        K[60] = 0x90befffa23631e28;
        K[61] = 0xa4506cebde82bde9;
        K[62] = 0xbef9a3f7b2c67915;
        K[63] = 0xc67178f2e372532b;
        K[64] = 0xca273eceea26619c;
        K[65] = 0xd186b8c721c0c207;
        K[66] = 0xeada7dd6cde0eb1e;
        K[67] = 0xf57d4f7fee6ed178;
        K[68] = 0x06f067aa72176fba;
        K[69] = 0x0a637dc5a2c898a6;
        K[70] = 0x113f9804bef90dae;
        K[71] = 0x1b710b35131c471b;
        K[72] = 0x28db77f523047d84;
        K[73] = 0x32caab7b40c72493;
        K[74] = 0x3c9ebe0a15c9bebc;
        K[75] = 0x431d67c49c100d4c;
        K[76] = 0x4cc5d4becb3e42b6;
        K[77] = 0x597f299cfc657e2a;
        K[78] = 0x5fcb6fab3ad6faec;
        K[79] = 0x6c44198c4a475817;
    }
}

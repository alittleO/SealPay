// 用本地合成数据验证恢复边界，无真实钱包、访问凭证或网络请求。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  maxUint256,
  parseAbi,
  parseAbiParameters,
  toHex,
  zeroHash,
  type Hex,
} from "viem";
import { acceptWalletHash, digest, type Call } from "./wallet-invoice.js";
import { checkMerchantEnvelope } from "./wallet-delegation.js";
import type { State } from "./runtime.js";

const from = "0x1111111111111111111111111111111111111111",
  to = "0x2222222222222222222222222222222222222222";
const manager = "0xdb9b1e94b5b69df7e401ddbede43491141047db3";
const call: Call = { name: "create", from, to, data: "0xb94ee2e60000" };
const rule = {
  enforcer: "0xbd7b277507723490cd50b12eaafe87c616be6880",
  terms: concatHex(["0x01", from, zeroHash]),
  args: "0x",
} as const;
const context = encodeAbiParameters(
  parseAbiParameters(
    "(address delegate,address delegator,bytes32 authority,(address enforcer,bytes terms,bytes args)[] caveats,uint256 salt,bytes signature)[]",
  ),
  [
    [
      {
        delegate: from,
        delegator: from,
        authority: toHex(maxUint256, { size: 32 }),
        caveats: [rule],
        salt: 123n,
        signature: toHex(1n, { size: 65 }),
      },
    ],
  ],
);
const inner = concatHex([to, zeroHash, call.data]);
function envelope(
  calls: Hex[] = [inner],
  modes: Hex[] = [zeroHash],
  contexts: Hex[] = [context],
) {
  return encodeFunctionData({
    abi: parseAbi(["function redeemDelegations(bytes[],bytes32[],bytes[])"]),
    functionName: "redeemDelegations",
    args: [contexts, modes, calls],
  });
}
test("只允许商户单次自调用，拒绝换地址、金额、权限、批量、尾随数据和入金包装", () => {
  checkMerchantEnvelope(call, envelope());
  for (const data of [
    envelope([inner, inner]),
    envelope([concatHex([from, zeroHash, call.data])]),
    envelope([concatHex([to, toHex(1n, { size: 32 }), call.data])]),
    envelope([inner], [toHex(1n, { size: 32 })]),
    envelope([inner], [zeroHash], [context, context]),
    envelope(
      [inner],
      [zeroHash],
      [context.replace(from.slice(2), to.slice(2)) as Hex],
    ),
    concatHex([envelope(), "0x00"]),
  ])
    assert.throws(() => checkMerchantEnvelope(call, data));
  assert.throws(() =>
    checkMerchantEnvelope({ ...call, name: "fund" }, envelope()),
  );
  assert.throws(() =>
    checkMerchantEnvelope({ ...call, data: "0xab00" }, envelope()),
  );
});
test("提交原哈希逐项核对商户锁、网络、委托实现与序号，错误时不改变状态", async () => {
  const hash = toHex(978n, { size: 32 });
  const s: State = {
    recipients: [from],
    hashes: {},
    keys: {},
    payments: {},
    operations: {},
    walletRequest: {
      name: "create",
      digest: digest(call),
      nonce: 2,
      gas: "400000",
      price: "50000000",
    },
  };
  const good = {
    hash,
    from,
    to: manager,
    chainId: 56,
    nonce: 2,
    input: envelope(),
    blockNumber: 123n,
    value: 0n,
    gas: 500000n,
    gasPrice: 50000000n,
    type: "legacy",
  };
  const code = "0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b";
  let writes = 0;
  const attempt = (patch: object, impl = code) =>
    acceptWalletHash(
      {
        getChainId: async () => 56,
        getTransaction: async () => ({ ...good, ...patch }),
        getCode: async () => impl,
      } as unknown as Parameters<typeof acceptWalletHash>[0],
      s,
      call,
      hash,
      () => {
        writes++;
      },
    );
  const before = structuredClone(s);
  for (const patch of [
    { from: to },
    { nonce: 3 },
    { to: from },
    { value: 1n },
    { chainId: 137 },
    { hash: zeroHash },
    { type: "eip7702", authorizationList: [] },
    { input: envelope([inner, inner]) },
  ])
    await assert.rejects(attempt(patch));
  await assert.rejects(attempt({}, "0x"));
  assert.equal(writes, 0);
  assert.deepEqual(s, before);
  await attempt({});
  assert.equal(s.hashes.create, hash);
  assert.equal(s.walletRequest, undefined);
  await assert.rejects(attempt({}));
  assert.equal(writes, 1);
});

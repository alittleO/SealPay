// 仅核验已经上链的 MetaMask 商户自调用。不创建授权，也不替用户签名。
import {
  concatHex,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  maxUint256,
  parseAbi,
  parseAbiParameters,
  size,
  toHex,
  zeroHash,
  type Hex,
} from "viem";
import { recoverAuthorizationAddress } from "viem/utils";
import { ensure } from "./runtime.js";
import type { Call } from "./wallet-invoice.js";
import type { publicBsc } from "./payments.js";

type Client = ReturnType<typeof publicBsc>;
type WalletTx = Awaited<ReturnType<Client["getTransaction"]>>;
const manager = "0xdb9b1e94b5b69df7e401ddbede43491141047db3";
const implementation = "0x63c0c19a282a1b52b07dd5a65b58948a07dae32b";
const enforcer = "0xbd7b277507723490cd50b12eaafe87c616be6880";
const redeem = parseAbi([
  "function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)",
]);
const context = parseAbiParameters(
  "(address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)[]",
);

// 只允许一个根委托、一个商户、一次零原生币调用。重编码后逐字节比对，拒绝批处理、尾随数据和额外权限。
export function checkMerchantEnvelope(call: Call, input: Hex) {
  const {
    args: [contexts, modes, calls],
  } = decodeFunctionData({ abi: redeem, data: input });
  ensure(
    call.name !== "fund" &&
      contexts.length === 1 &&
      modes.length === 1 &&
      modes[0] === zeroHash &&
      calls.length === 1 &&
      calls[0] === concatHex([call.to, zeroHash, call.data]).toLowerCase(),
    "智能账户未按原请求单独调用发票合约。",
  );
  const [chain] = decodeAbiParameters(context, contexts[0]);
  const auth = chain[0],
    rule = auth?.caveats[0];
  ensure(
    chain.length === 1 &&
      auth.delegate === call.from &&
      auth.delegator === call.from &&
      auth.authority === toHex(maxUint256, { size: 32 }) &&
      size(auth.signature) === 65 &&
      auth.caveats.length === 1 &&
      rule.enforcer.toLowerCase() === enforcer &&
      rule.args === "0x" &&
      rule.terms === concatHex(["0x01", call.from, zeroHash]).toLowerCase() &&
      encodeAbiParameters(context, [chain]).toLowerCase() ===
        contexts[0].toLowerCase() &&
      encodeFunctionData({
        abi: redeem,
        functionName: "redeemDelegations",
        args: [contexts, modes, calls],
      }).toLowerCase() === input.toLowerCase(),
    "商户委托范围或编码不符。",
  );
}

export async function verifyMerchantEnvelope(
  client: Client,
  call: Call,
  tx: WalletTx,
) {
  ensure(
    tx.chainId === 56 &&
      tx.to?.toLowerCase() === manager &&
      getAddress(tx.from) === call.from &&
      tx.value === 0n &&
      tx.blockNumber !== null,
    "不是已上链的 BSC 商户委托交易。",
  );
  checkMerchantEnvelope(call, tx.input);
  // 首次升级时授权签名人必须也是商户。后续调用可以复用商户已安装的同一实现。
  const list = tx.authorizationList ?? [];
  if (tx.type === "eip7702" || list.length) {
    const a = list[0];
    ensure(
      tx.type === "eip7702" &&
        list.length === 1 &&
        a.chainId === 56 &&
        a.nonce === tx.nonce + 1 &&
        a.address.toLowerCase() === implementation &&
        getAddress(await recoverAuthorizationAddress({ authorization: a })) ===
          call.from,
      "智能账户授权链、实现地址或签名人不符。",
    );
  }
  const code = await client.getCode({ address: call.from });
  ensure(
    code?.toLowerCase() === concatHex(["0xef0100", implementation]),
    "商户智能账户实现不符。",
  );
}

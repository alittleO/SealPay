import { BSC_CHAIN_ID } from "./constants.js";

// 统一按 wei 比较。0.1 Gwei 只是本次演示的保护上限，不能用作缺省报价。
export const gasPriceCap = 100_000_000n;
export class BscGasError extends Error {}

export async function bscGasPrice(client: {
  getChainId(): Promise<number>;
  getGasPrice(): Promise<bigint>;
}) {
  if ((await client.getChainId()) !== BSC_CHAIN_ID)
    throw new BscGasError("Switch to BNB Smart Chain (56).");
  const price = await client.getGasPrice();
  if (typeof price !== "bigint" || price <= 0n || price > gasPriceCap)
    throw new BscGasError("Invalid BSC gas price or above the 0.1 Gwei limit.");
  return price;
}

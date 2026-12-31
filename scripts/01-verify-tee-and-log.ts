// 实盘零成本验证脚本：实时核验 NEAR Agent API Intel TDX DCAP 硬件链（7/7）、Witness Checkpoint、
// RFC 6962 公开瓦片包含证明，以及 NEAR RPC 动态 current_salt
import {
  fetchCurrentIntentsSalt,
  verifyPublicLeaf,
  verifyNearAgentTeeLive,
} from "@sealpay/core";
import { pinnedAgentTransport } from "@sealpay/core/node";
import { bytesToHex } from "@noble/hashes/utils";

async function main() {
  console.log(
    "=== 1. Live Intel TDX Remote Attestation + DCAP Hardware Chain Verification ===",
  );
  const tee = await verifyNearAgentTeeLive({ verifyDcapChain: true });
  for (const c of tee.checks) {
    console.log(`  [${c.passed ? "PASS" : "FAIL"}] ${c.label}: ${c.detail}`);
  }
  console.log("  DCAP Hardware Result:", tee.dcapHardwareCheck);
  console.log("  MRTD :", tee.mrtdHex.slice(0, 32) + "...");
  console.log("  RTMR3:", tee.rtmr3Hex.slice(0, 32) + "...");

  await pinnedAgentTransport(tee, async () =>
    console.log("  [PASS] Observed HTTPS certificate SPKI matches report_data"),
  );
  console.log(
    "\n=== 2. Live Witness Checkpoint + Real Log Leaf Inclusion Proof Check ===",
  );
  const ckpt = tee.witnessCheckpoint;
  if (!ckpt) throw new Error("No verified checkpoint");
  // 同时检验最早和最新条目，覆盖高层不完整的右侧子树。
  for (const index of [0n, ckpt.treeSize - 1n]) {
    const result = await verifyPublicLeaf(ckpt, undefined, index);
    console.log(
      `  [PASS] Leaf #${index}, ${result.proof.length} siblings → ${result.root}`,
    );
  }

  console.log("\n=== 3. Live NEAR RPC intents.near::current_salt ===");
  const salt = await fetchCurrentIntentsSalt();
  console.log(`  current_salt = ${bytesToHex(salt)}`);

  if (!tee.allCoreChecksPassed || !tee.dcapHardwareCheck.passed) {
    console.error("\nSome TEE checks failed!");
    process.exit(1);
  }
  console.log(
    "\nALL LIVE CRYPTOGRAPHIC CHECKS PASSED (7/7 TEE DCAP + RFC 6962 LIVE TILE + NEAR SALT)!",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

// 勾选仅在当前操作有效，不保存地址或把演示账户的确认复用于访问者。
import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { provider } from "./chain";

export function useRiskReview() {
  const [checked, set] = useState(false);
  useEffect(() => {
    const clear = () => set(false);
    const wallet = provider();
    wallet?.on?.("accountsChanged", clear);
    wallet?.on?.("chainChanged", clear);
    return () => {
      wallet?.removeListener?.("accountsChanged", clear);
      wallet?.removeListener?.("chainChanged", clear);
    };
  }, []);
  return {
    checked,
    reset: () => set(false),
    requireReview() {
      if (!checked) throw new Error("Review the mainnet risks before signing.");
      set(false);
    },
    input: (
      <label className="risk-check">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => set(e.target.checked)}
        />
        <span>
          I understand the risks and have reviewed the terms for this action.
        </span>
      </label>
    ),
  };
}

export function RiskNotice() {
  return (
    <aside className="risk-info" aria-label="Mainnet risks">
      <ShieldAlert size={18} />
      <div>
        <b>Real funds on mainnet</b>
        <p>
          The NEAR Agent API is an experimental beta. You can lose all funds or
          access to them. BSC transactions are irreversible. Amounts, timing and
          published receipts can link accounts.
        </p>
        <div className="risk-links">
          <a
            href="https://docs.near-intents.org/security-compliance/terms-of-service"
            target="_blank"
            rel="noreferrer"
          >
            1Click API terms ↗
          </a>
          <a
            href="https://app.outlayer.ai/terms"
            target="_blank"
            rel="noreferrer"
          >
            OutLayer terms ↗
          </a>
          <a
            href="https://github.com/NEAR-Intents-Agent-API/sdk-typescript#create-an-agent"
            target="_blank"
            rel="noreferrer"
          >
            Agent owner requirements ↗
          </a>
        </div>
      </div>
    </aside>
  );
}

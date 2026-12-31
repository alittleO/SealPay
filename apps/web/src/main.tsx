// 路由使用静态站点的历史记录回退；切换账户时清理旧钱包的页面状态。
import { Buffer } from "buffer";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import {
  ShieldCheck,
  FileText,
  Users,
  ArrowLeftRight,
  Wallet,
  X,
  Check,
  Copy,
} from "lucide-react";
import type { Address } from "viem";
import { wallet, provider, short, errorText } from "./chain";
import { Audit } from "./Audit";
import { Invoices, OneClick, Payroll } from "./Tools";
import "./style.css";
// DCAP 依赖的 ASN.1 库在浏览器中需要 Buffer。
Object.assign(globalThis, { Buffer });
const tabs = [
  ["/verify", "Audit console", ShieldCheck],
  ["/invoices", "Invoice studio", FileText],
  ["/payroll", "Batch payroll", Users],
  ["/oneclick", "1Click", ArrowLeftRight],
] as const;
// 保留新标签页、复制链接与浏览器前进后退。
const route = () => location.pathname.replace(/\/+$/, "") || "/verify";
function App() {
  const [path, change] = useState(route);
  const [account, setAccount] = useState<Address>();
  const [msg, message] = useState("");
  const [copied, copy] = useState(false);
  const [menu, toggle] = useState(false);
  const active = tabs.find((t) => t[0] === path) ?? tabs[0];
  useEffect(() => {
    const onPop = () => change(route());
    const clear = () => {
      setAccount(undefined);
      toggle(false);
    };
    const eth = provider();
    addEventListener("popstate", onPop);
    eth?.on?.("accountsChanged", clear);
    eth?.on?.("chainChanged", clear);
    return () => {
      removeEventListener("popstate", onPop);
      eth?.removeListener?.("accountsChanged", clear);
      eth?.removeListener?.("chainChanged", clear);
    };
  }, []);
  useEffect(() => {
    document.title = active[1] + " · SealPay";
    message("");
    toggle(false);
  }, [active]);
  function navigate(e: React.MouseEvent<HTMLAnchorElement>) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
      return;
    e.preventDefault();
    const url = e.currentTarget.pathname;
    if (url !== location.pathname) history.pushState(null, "", url);
    change(url);
    window.scrollTo(0, 0);
  }
  async function connect() {
    const result = await wallet(account);
    setAccount(result.account);
    return result;
  }
  return (
    <>
      <header>
        <div className="wrap bar">
          <a className="brand" href="/verify" onClick={navigate}>
            <img width="34" src="/seal.svg" alt="" />
            SealPay
          </a>
          <nav aria-label="Workspace">
            {tabs.map(([url, label, Icon]) => (
              <a
                key={url}
                href={url}
                aria-current={url === active[0] ? "page" : undefined}
                onClick={navigate}
              >
                <Icon size={17} />
                {label}
              </a>
            ))}
          </nav>
          <div className="wallet">
            <span className="chain">
              <svg width="19" viewBox="0 0 24 24" fill="#eaae04" aria-hidden>
                <path d="M12 0 19 7 16.3 9.7 12 5.4 7.7 9.7 5 7ZM3 9l3 3-3 3-3-3Zm18 0 3 3-3 3-3-3Zm-9-1 4 4-4 4-4-4ZM5 17l2.7-2.7L12 18.6l4.3-4.3L19 17l-7 7Z" />
              </svg>
              BNB Chain
            </span>
            <button
              className="btn dark"
              onClick={() =>
                account
                  ? toggle(!menu)
                  : connect().catch((err) => message(errorText(err)))
              }
            >
              <Wallet size={16} />
              {account ? short(account) : "Connect wallet"}
            </button>
            {menu && account && (
              <div className="popover card">
                <button
                  onClick={() =>
                    navigator.clipboard
                      .writeText(account)
                      .then(() => copy(true))
                      .catch(() => message(account))
                  }
                >
                  {copied ? <Check /> : <Copy />}Copy address
                </button>
                <button
                  onClick={() => {
                    setAccount(undefined);
                    toggle(false);
                    copy(false);
                  }}
                >
                  <X />
                  Disconnect locally
                </button>
              </div>
            )}
          </div>
        </div>
      </header>
      <main className="wrap">
        {msg && (
          <div role="alert" className="notice">
            {msg}
            <button onClick={() => message("")} aria-label="Dismiss">
              <X size={16} />
            </button>
          </div>
        )}
        {active[0] === "/verify" ? (
          <Audit />
        ) : active[0] === "/payroll" ? (
          <Payroll />
        ) : active[0] === "/invoices" ? (
          <Invoices connect={connect} />
        ) : (
          <OneClick connect={connect} account={account} />
        )}
      </main>
      <footer className="wrap">
        <span>
          SealPay <i /> Nomination: Confidential Payments
        </span>
        <a
          href="https://docs.near-intents.org/integration/agent-api/receipts"
          target="_blank"
          rel="noreferrer"
        >
          Receipt documentation ↗
        </a>
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);

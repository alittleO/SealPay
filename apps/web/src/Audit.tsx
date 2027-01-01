// 每次审计都重新取随机挑战，网络错误和合约拒绝分开显示。
import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  Users as UsersIcon,
  Activity,
  ArrowUpRight,
  ArrowRight,
  Blocks,
  BookOpenCheck,
  Check,
  ChevronRight,
  Clock3,
  Cpu,
  FileCheck2,
  ReceiptText,
  EyeOff,
  Fingerprint,
  GitFork,
  Link2,
  ListChecks,
  LockKeyholeOpen,
  RefreshCw,
  Repeat2,
  ShieldAlert,
  ShieldCheck,
  UserRoundX,
  X,
  Coins,
  CircleCheck,
  LoaderCircle,
  ExternalLink,
  type LucideIcon,
} from "lucide-react";
import {
  verifyNearAgentTeeLive,
  verifyPublicLeaf,
  type TeeVerificationReport,
} from "@sealpay/core";
import {
  getBlock,
  short,
  challenge,
  checkDelivery,
  confirmedReceipt,
  verifyArchivedInvoice,
  type Payment,
  evidence,
  scanner,
  errorText,
  historicalProof,
} from "./chain";
import { OrderCheck, Visibility } from "./OrderCheck";
import { bundleFor } from "./bundle";
import { money, receiptPreview } from "./receiptDisplay";
import { Chip } from "./Chip";
import type { Hex } from "viem";
import routes from "./data/near-withdrawals.json";
type AuditData = {
  block?: bigint;
  tee?: TeeVerificationReport;
  leaf?: Awaited<ReturnType<typeof verifyPublicLeaf>>;
  errors: string[];
  time?: Date;
};
const tests = [
  ["Replay receipt", Repeat2],
  ["Tamper amount", Coins],
  ["Replace recipient", UserRoundX],
  ["Disable privacy", LockKeyholeOpen],
] as const;
function Delivery({ record }: { record: Payment }) {
  const [line, setLine] = useState("Checking BSC transfer events…");
  const [senders, setSenders] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    checkDelivery(record)
      .then(({ amount, senders }) => {
        if (!active) return;
        setLine(money(amount) + " USDT delivery verified on BSC.");
        setSenders(senders);
      })
      .catch(() => {
        if (active)
          setLine(
            "BSC delivery could not be verified. Check the receipt and RPC connection.",
          );
      });
    return () => {
      active = false;
    };
  }, [record]);
  return (
    <>
      <p role="status">{line}</p>
      {senders.length > 0 && (
        <div className="delivery-sender">
          {senders.map((address) => (
            <div className="row" key={address}>
              BSC token sender{" "}
              <Link href={scanner + "/address/" + address}>
                {short(address)}
              </Link>
            </div>
          ))}
          <small>
            This address released the USDT on BSC. The transfer alone cannot
            identify who funded the payment.
          </small>
        </div>
      )}
    </>
  );
}
function Details({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <section>
        <div className="row">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  );
}
function ProofRow({
  icon: Icon,
  name,
  detail,
  status,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  detail: string;
  status?: boolean;
  onClick: () => void;
}) {
  return (
    <button className="proofrow" onClick={onClick}>
      <span className="icon">
        <Icon size={19} />
      </span>
      <span>
        {name}
        <small>{detail}</small>
      </span>
      <span
        className={"badge " + (status ? "good" : status === false ? "bad" : "")}
      >
        {status ? (
          <>
            <Check size={13} />
            Verified
          </>
        ) : status === false ? (
          "Unavailable"
        ) : (
          "Checking"
        )}
      </span>
      <ChevronRight size={15} />
    </button>
  );
}
function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="link" href={href} target="_blank" rel="noreferrer">
      {children}
      <ArrowUpRight size={14} />
    </a>
  );
}
function MerchantDemo({
  invoice,
  open,
}: {
  invoice: NonNullable<typeof evidence.invoice>;
  open: () => void;
}) {
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof verifyArchivedInvoice>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const preview = receiptPreview(invoice.payment);
  async function verify() {
    setResult(undefined);
    setError("");
    setBusy(true);
    try {
      setResult(await verifyArchivedInvoice());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const recipient = result?.recipient ?? preview?.recipient;
  const reference = result?.reference ?? preview?.reference;
  return (
    <section className="merchant-demo card" aria-labelledby="demo-title">
      <div className="merchant-intro">
        <div className="eyebrow">
          <ShieldCheck size={17} />
          NEAR Intents · Confidential payments
        </div>
        <h1 id="demo-title">
          {result
            ? "Invoice #" + invoice.id + " verified"
            : "Did this invoice get paid?"}
        </h1>
        <p>
          {result
            ? "The recipient and payment reference match. The vault on BNB Smart Chain marked the receipt as used, so it cannot settle another invoice."
            : "A supplier needs proof of payment for one order. Check this BNB Chain demo without asking for the customer’s treasury address."}
        </p>
        <div className="merchant-actions">
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={verify}
          >
            {busy ? (
              <LoaderCircle className="animate-spin" />
            ) : result ? (
              <RefreshCw />
            ) : (
              <FileCheck2 />
            )}
            {busy
              ? "Checking invoice…"
              : result
                ? "Verify again"
                : error
                  ? "Retry verification"
                  : "Verify invoice #" + invoice.id}
          </button>
          <button className="link" onClick={open}>
            View receipt <ChevronRight size={16} />
          </button>
        </div>
        {error ? (
          <p className="merchant-error" role="alert">
            Verification incomplete. {error}
          </p>
        ) : (
          <small>
            {result ? (
              <Link href={scanner + "/tx/" + invoice.settle}>
                Settled on BSC · Block #{String(result.block)}
              </Link>
            ) : (
              "Read only · No wallet or gas required"
            )}
          </small>
        )}
      </div>
      <div className="receipt-paper" aria-live="polite" aria-atomic="true">
        <div className="row">
          <h2>
            <ReceiptText />
            Invoice #{invoice.id}
          </h2>
          <span className={"receipt-state" + (result ? " passed" : "")}>
            {result && <CircleCheck size={14} />}
            {result
              ? "Settled"
              : busy
                ? "Checking…"
                : error
                  ? "Unverified"
                  : "Demo receipt"}
          </span>
        </div>
        <div className="receipt-amounts">
          <div>
            <small>{result ? "Expected" : "On receipt"}</small>
            <strong>
              {result ? money(result.expected) : (preview?.amount ?? "—")}
            </strong>{" "}
            USDT
          </div>
          <ArrowRight size={21} />
          <div>
            <small>Received</small>
            {result ? (
              <Link href={scanner + "/tx/" + invoice.payment.tx}>
                <strong>{money(result.received)}</strong> USDT
              </Link>
            ) : (
              <strong>—</strong>
            )}
          </div>
        </div>
        <dl>
          <div>
            <dt>Recipient</dt>
            <dd>
              <code title={recipient}>
                {recipient ? short(recipient) : "—"}
              </code>
              {result && <CircleCheck aria-label="Recipient matched" />}
            </dd>
          </div>
          <div>
            <dt>Payment reference</dt>
            <dd>
              <code>{reference ?? "—"}</code>
              {result && <CircleCheck aria-label="Reference matched" />}
            </dd>
          </div>
          <div>
            <dt>Payer address</dt>
            <dd>
              {result ? (
                <>
                  Omitted from receipt <EyeOff />
                </>
              ) : (
                "—"
              )}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

// 仅当本轮在 BSC 读到成功且达到三次确认的交易时显示绿色。这里只证明交易状态。
function BscConfirmation({
  hash,
  block,
  finished,
}: {
  hash: Hex;
  block?: bigint;
  finished: boolean;
}) {
  const [status, set] = useState<"Checking" | "Confirmed" | "Unverified">(
    "Checking",
  );
  useEffect(() => {
    if (!block) return;
    let active = true;
    confirmedReceipt(hash, block).then(
      () => {
        if (active) set("Confirmed");
      },
      () => {
        if (active) set("Unverified");
      },
    );
    return () => {
      active = false;
    };
  }, [hash, block]);
  const label = !block && finished ? "Unverified" : status;
  return (
    <span
      className={"badge bsc-status" + (label === "Confirmed" ? " good" : "")}
      title={
        label === "Confirmed"
          ? "BSC transaction succeeded with at least three confirmations."
          : "Use Run checks to refresh the BSC transaction status."
      }
    >
      {label}
    </span>
  );
}

// 只按完整的目标交易哈希配对。补充的浏览器链接不属于 Witness 签名内容。
function NearWithdrawals() {
  const { invoice, payroll } = evidence;
  if (!invoice) return null;
  const links = [invoice.payment, ...payroll].map((p) =>
    routes.find((r) => r.bscTx === p.tx),
  );
  if (links.length !== 3 || links.some((r) => !r)) return null;
  return (
    <section className="near-withdrawals" aria-label="NEAR withdrawals">
      <div className="row">
        <b>NEAR withdrawals</b>
        <span>Bridge origin nonce</span>
      </div>
      <div className="near-links">
        {links.map(
          (route, i) =>
            route && (
              <Link
                key={route.bscTx}
                href={"https://nearblocks.io/txns/" + route.nearTx}
              >
                <span>
                  {["Invoice #" + invoice.id, "Alice", "Bob"][i]}
                  <code>{route.originNonce}</code>
                </span>
              </Link>
            ),
        )}
      </div>
      <p>
        Three different withdrawal accounts sent funds through the same bridge.
        Match each nonce to its BSC payout. Amounts, recipients and the roughly
        24-minute window can still link these demo payments.
      </p>
    </section>
  );
}

function Evidence({
  open,
  block,
  finished,
}: {
  open: (detail: string) => void;
  block?: bigint;
  finished: boolean;
}) {
  const { contracts, invoice, payroll, funding } = evidence;
  // 尚无结算时，先让评委看到已上链的部署和源码验证入口。
  const [filter, select] = useState(
    contracts && !invoice ? "Contracts" : "Payments",
  );
  const payout = (name: string, index: number) => {
    const info = receiptPreview(payroll[index]);
    return info
      ? name + " · " + info.amount + " USDT"
      : "Payroll transfer " + (index + 1);
  };
  const rows: [string, Hex | undefined, LucideIcon][] = [
    ["Invoice settlement", invoice?.settle, FileCheck2],
    [payout("Alice", 0), payroll[0]?.tx, UsersIcon],
    [payout("Bob", 1), payroll[1]?.tx, UsersIcon],
  ];
  if (invoice) rows.push(["Merchant payout", invoice.payment.tx, Coins]);
  if (funding) rows.push(["Pool deposit", funding, Coins]);
  if (invoice) rows.push(["Invoice creation", invoice.create, FileCheck2]);
  const contractRows = [
    ["NearLogLightClient", contracts?.lightClient, contracts?.lightClientTx],
    ["ConfidentialInvoiceVault", contracts?.vault, contracts?.vaultTx],
  ];
  return (
    <section className="card panel evidence">
      <div className="row">
        <h2>
          <Blocks />
          Mainnet evidence
        </h2>
        <div className="switch">
          {["Payments", "Contracts"].map((v) => (
            <button
              className={filter === v ? "selected" : ""}
              key={v}
              onClick={() => select(v)}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {filter === "Payments" ? (
        <>
          <div className="tx headerRow">
            <span>Transaction</span>
            <span>BscScan</span>
            <span>Record</span>
          </div>
          {rows.map(([label, hash, Icon], i) => (
            <div key={label} className="tx">
              <span>
                <Icon size={17} />
                {label}
              </span>
              {hash ? (
                <Link href={scanner + "/tx/" + hash}>{short(hash)}</Link>
              ) : (
                <span className="muted">—</span>
              )}
              {hash ? (
                i < 3 ? (
                  <button className="link" onClick={() => open("record" + i)}>
                    Proof <ChevronRight size={15} />
                  </button>
                ) : (
                  <BscConfirmation
                    key={hash + String(block)}
                    hash={hash}
                    block={block}
                    finished={finished}
                  />
                )
              ) : (
                <span className="badge">
                  <Clock3 size={12} />
                  Pending
                </span>
              )}
            </div>
          ))}
          <NearWithdrawals />
          <p className="fine">
            {invoice
              ? "All three recipients are demo accounts. Publishing the deposit and payouts together links them. Keep real payroll records private."
              : contracts
                ? "Both contracts are deployed. No completed payments have been published."
                : "Awaiting deployment and live payments. No transactions recorded."}
          </p>
        </>
      ) : (
        <>
          {contractRows.map(([name, addr, tx]) => (
            <div className="contract" key={name}>
              <div className="contract-id">
                <b>{name}</b>
                {addr && (
                  <Link href={scanner + "/address/" + addr}>
                    <code>{short(addr)}</code>
                  </Link>
                )}
              </div>
              {addr ? (
                <div className="row">
                  <Link href={scanner + "/tx/" + tx}>Deployment</Link>
                  <Link href={"https://repo.sourcify.dev/56/" + addr}>
                    Sourcify
                  </Link>
                </div>
              ) : (
                <span className="badge">Not deployed</span>
              )}
            </div>
          ))}
          {evidence.activation && (
            <div className="contract">
              <b>Owner activation</b>
              <div className="row">
                <Link href={scanner + "/tx/" + evidence.activation.bscTx}>
                  BSC
                </Link>
                <Link
                  href={
                    "https://nearblocks.io/txns/" + evidence.activation.nearTx
                  }
                >
                  NEAR
                </Link>
              </div>
            </div>
          )}
          {evidence.activation?.policyTx && (
            <div className="contract">
              <b>Agent policy</b>
              <Link
                href={
                  "https://nearblocks.io/txns/" + evidence.activation.policyTx
                }
              >
                NEAR transaction
              </Link>
            </div>
          )}
          <p className="fine">
            {contracts
              ? "Check the creation and runtime bytecode matches on Sourcify. Each deployment links to its BscScan receipt."
              : "Deployment receipts and source verification will appear here."}
          </p>
        </>
      )}
    </section>
  );
}

function Challenges() {
  const [results, setResults] = useState<
    Record<number, { msg: string; ok?: boolean; detail?: string }>
  >({});
  async function check(i: number) {
    const set = (msg: string, ok?: boolean, detail?: string) =>
      setResults((r) => ({ ...r, [i]: { msg, ok, detail } }));
    set("Checking…");
    try {
      const result = await challenge(i);
      const detail = result.computedRoot
        ? "computedRoot   " +
          result.computedRoot +
          "\nexpectedRoot   " +
          result.expectedRoot
        : result.used
          ? "nullifier   " +
            result.nullifier +
            "\nvault.usedReceipts(nullifier) === true"
          : undefined;
      set("Rejected · " + result.errorName, true, detail);
    } catch (err) {
      set(errorText(err), false);
    }
  }
  return (
    <section className="card panel attacks">
      <div className="row">
        <h2>
          <ShieldAlert />
          Adversarial tests
        </h2>
        <span className="mono rpc">eth_call</span>
      </div>
      <p>
        Try reusing the receipt or changing a field. Each test checks the
        original first, then asks the mainnet vault to verify the modified call.
      </p>
      <div className="testgrid">
        {tests.map(([label, Icon], i) => (
          <button
            key={label}
            disabled={!evidence.invoice || results[i]?.msg === "Checking…"}
            onClick={() => check(i)}
          >
            <Icon size={17} />
            {label}
            <ArrowUpRight size={15} />
          </button>
        ))}
      </div>
      {!evidence.invoice ? (
        <p className="fine">
          <Clock3 size={14} />
          Available after the first invoice settles.
        </p>
      ) : (
        Object.entries(results).map(([i, r]) => (
          <div key={i}>
            <p className={r.ok ? "positive" : "fine"}>
              {tests[+i][0]} · {r.msg}
            </p>
            {r.detail && <pre className="revert-data">{r.detail}</pre>}
          </div>
        ))
      )}
    </section>
  );
}

export function Audit() {
  const [data, set] = useState<AuditData>({ errors: [] });
  const [dialog, open] = useState("");
  const [round, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    const next: AuditData = { errors: [] };
    function sync() {
      if (active) set({ ...next, errors: [...next.errors] });
    }
    sync();
    const block = getBlock()
      .then((v) => {
        next.block = v;
        sync();
      })
      .catch((e) => next.errors.push("BSC · " + errorText(e)));
    async function verify() {
      try {
        next.tee = await verifyNearAgentTeeLive();
        sync();
        if (next.tee.witnessCheckpoint)
          next.leaf = await verifyPublicLeaf(
            next.tee.witnessCheckpoint,
            "/log",
          );
      } catch (e) {
        next.errors.push(errorText(e));
      }
    }
    Promise.all([block, verify()]).finally(() => {
      next.time = new Date();
      sync();
    });
    return () => {
      active = false;
    };
  }, [round]);
  const { tee, block, time, leaf } = data;
  const ckpt = tee?.witnessCheckpoint;
  const passed = tee?.checks.filter((c) => c.passed).length;
  const ready = !!(block && tee?.allCoreChecksPassed && leaf);
  const record = [evidence.invoice?.payment, ...evidence.payroll][
    Number(dialog.slice(6))
  ];
  function proofStatus(p: NonNullable<typeof record>) {
    try {
      historicalProof(p);
      return "Verified against the archived Witness checkpoint.";
    } catch {
      return "Invalid proof.";
    }
  }
  return (
    <>
      {evidence.invoice && (
        <MerchantDemo invoice={evidence.invoice} open={() => open("record0")} />
      )}
      <OrderCheck />
      <aside className="audit-risk">
        <b>Mainnet beta</b> Funds may be lost.{" "}
        <a
          href="https://docs.near-intents.org/security-compliance/terms-of-service"
          target="_blank"
          rel="noreferrer"
        >
          §7.1
        </a>{" "}
        · Amounts, recipients and timing are public. Sharing receipts can link
        payments.
      </aside>
      <div className="dashboard">
        <Evidence open={open} block={block} finished={!!time} />
        <Challenges />
      </div>
      {evidence.invoice && <Visibility />}
      <div className="title">
        <div>
          {evidence.invoice ? <h2>Network checks</h2> : <h1>Audit console</h1>}
          <p>
            Inspect the current hardware attestation and a sample log entry
            separately from the invoice.
          </p>
        </div>
        <div className="refresh">
          {time && (
            <span className="muted">
              Updated {time.toLocaleTimeString("en-GB")}
            </span>
          )}
          <button
            className="btn"
            disabled={!time}
            onClick={() => refresh(round + 1)}
          >
            <RefreshCw size={15} className={!time ? "animate-spin" : ""} />
            {time ? "Run checks" : "Checking…"}
          </button>
        </div>
      </div>
      <div className="dashboard">
        <section className="hero card">
          <Chip />
          <div className="relative">
            <div className="eyebrow">
              <Cpu size={16} />
              Intel TDX attestation
            </div>
            <div className="count">
              {passed ?? "–"}
              <span>/ 7</span>
            </div>
            <h2>
              {tee?.allCoreChecksPassed ? (
                <>
                  <CircleCheck size={19} />
                  All checks passed
                </>
              ) : !tee && !time ? (
                <>
                  <LoaderCircle className="animate-spin" />
                  Verifying hardware
                </>
              ) : (
                "Verification incomplete"
              )}
            </h2>
            <button className="btn" onClick={() => open("report")}>
              View report <ArrowRight size={15} />
            </button>
          </div>
        </section>
        <section className="card panel proofs">
          <div className="row">
            <h2>
              <Activity />
              Network proofs
            </h2>
            <span className={ready ? "live" : "muted"}>
              <i />
              {ready ? "Live" : time ? "Incomplete" : "Checking"}
            </span>
          </div>
          <ProofRow
            icon={Link2}
            name="BNB Smart Chain"
            detail={
              block
                ? "Block #" + block.toLocaleString("en-US")
                : "Mainnet · Chain 56"
            }
            status={block ? true : time ? false : undefined}
            onClick={() => open("network")}
          />
          <ProofRow
            icon={Fingerprint}
            name="NEAR Witness"
            detail={
              ckpt
                ? ckpt.treeSize.toLocaleString("en-US") + " log entries"
                : "Ed25519 checkpoint"
            }
            status={ckpt ? true : time ? false : undefined}
            onClick={() => open("witness")}
          />
          <ProofRow
            icon={GitFork}
            name="Merkle inclusion"
            detail={
              leaf
                ? "RFC 6962 · " + leaf.proof.length + " siblings"
                : "RFC 6962 · Public tiles"
            }
            status={leaf ? true : time ? false : undefined}
            onClick={() => open("leaf")}
          />
        </section>
      </div>
      {data.errors.map((e) => (
        <div className="notice" role="alert" key={e}>
          {e}
        </div>
      ))}
      {dialog && (
        <Details
          title={
            dialog === "report"
              ? "Intel TDX verification"
              : dialog === "network"
                ? "BNB Smart Chain"
                : dialog === "witness"
                  ? "Witness checkpoint"
                  : dialog === "leaf"
                    ? "Merkle inclusion"
                    : "Payment receipt"
          }
          close={() => open("")}
        >
          {dialog === "report" && (
            <>
              <p>
                Six application and log checks plus the Intel DCAP certificate
                chain. The browser checks reported key bindings, without direct
                access to the TLS socket.
              </p>
              {tee?.checks.map((c) => (
                <div key={c.id} className="check">
                  <b>
                    {c.passed ? (
                      <ShieldCheck className="positive" />
                    ) : (
                      <ShieldAlert />
                    )}
                    {c.label}
                  </b>
                  <small>{c.detail}</small>
                </div>
              ))}
              {!tee && (
                <p>
                  {time
                    ? "Report unavailable."
                    : "Waiting for the live report…"}
                </p>
              )}
              {tee && (
                <pre>
                  {JSON.stringify(
                    {
                      appId: tee.appId,
                      composeHash: tee.composeHash,
                      challenge: tee.nonceHex,
                      mrtd: tee.mrtdHex,
                      rtmr3: tee.rtmr3Hex,
                    },
                    null,
                    2,
                  )}
                </pre>
              )}
            </>
          )}
          {dialog === "network" && (
            <>
              <p>Chain ID 56 · Latest block at verification time</p>
              {block && (
                <Link href={scanner + "/block/" + block}>
                  Block #{String(block)}
                </Link>
              )}
            </>
          )}
          {dialog === "witness" && ckpt && (
            <>
              <p>
                <BookOpenCheck />
                Signature verified using the pinned Ed25519 key.
              </p>
              <pre>
                {JSON.stringify(
                  {
                    payload: ckpt.rawPayload,
                    signature: ckpt.rawSignatureBase64,
                  },
                  null,
                  2,
                )}
              </pre>
            </>
          )}
          {dialog === "leaf" && leaf && (
            <>
              <p>
                <ListChecks />
                Public leaf #{String(leaf.index)} reconstructs the signed root.
              </p>
              <pre>
                {JSON.stringify(
                  { root: leaf.root, proof: leaf.proof },
                  null,
                  2,
                )}
              </pre>
            </>
          )}
          {dialog.startsWith("record") && record && (
            <>
              <p>{proofStatus(record)}</p>
              <Delivery record={record} key={record.tx} />
              {dialog === "record0" && evidence.invoice && (
                <p>Invoice #{evidence.invoice.id}</p>
              )}
              <a
                className="btn primary"
                download={
                  "sealpay-proof-" + record.receipt.leaf_index + ".json"
                }
                href={
                  "data:application/json;charset=utf-8," +
                  encodeURIComponent(
                    JSON.stringify(
                      bundleFor(
                        record,
                        dialog === "record0" ? evidence.invoice?.id : undefined,
                        routes.find((r) => r.bscTx === record.tx)?.nearTx,
                      ),
                      null,
                      2,
                    ),
                  )
                }
              >
                Download proof bundle (.json)
              </a>
              <small>
                One receipt, signed checkpoint, inclusion path and transaction
                links. Verify in Invoice studio.
              </small>
              <pre>{JSON.stringify(record, null, 2)}</pre>
              <a
                className="btn"
                download={"receipt-" + record.receipt.leaf_index + ".json"}
                href={
                  "data:application/json;charset=utf-8," +
                  encodeURIComponent(JSON.stringify(record.receipt))
                }
              >
                Save receipt <ExternalLink size={14} />
              </a>
            </>
          )}
          {!dialog.startsWith("record") && (
            <>
              {data.errors.map((e) => (
                <p key={e}>{e}</p>
              ))}
              {!time && dialog !== "report" && <p>Checking live data…</p>}
            </>
          )}
        </Details>
      )}
    </>
  );
}

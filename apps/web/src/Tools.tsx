// 浏览器业务页。发票条款只提交摘要，报价和发薪规划不触发资金操作。
import {
  bundleLimit,
  inspectBundle,
  isBundleInput,
  type ProofResult,
} from "./bundle";
import { RiskNotice, useRiskReview } from "./Risk";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownUp,
  ArrowRight,
  Check,
  Clipboard,
  FileCheck2,
  FilePlus2,
  Fingerprint,
  KeyRound,
  Plus,
  RefreshCw,
  Route,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  Wallet,
} from "lucide-react";
import {
  formatUnits,
  isAddress,
  keccak256,
  parseEventLogs,
  parseUnits,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import {
  authenticate1ClickWithErc191,
  BSC_ASSETS,
  buildAntiCorrelationPayrollPlan,
  buildErc191AuthMessage,
  buildVerifiedReceiptBundle,
  checkpointArgs,
  matchInvoiceTerms,
  fetch1ClickConfidentialBalances,
  fetchLiveBscDryQuote,
} from "@sealpay/core";
import {
  abi,
  errorText,
  evidence,
  getBlock,
  readInvoice,
  proofVault,
  rpc,
  scanner,
  short,
  vault,
  provider,
  type Connect,
} from "./chain";
function Intro({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="title">
      <div>
        <h1>{title}</h1>
        <p>{children}</p>
      </div>
    </div>
  );
}
function useRunState() {
  const [error, set] = useState("");
  const [busy, pending] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    set("");
    pending(true);
    try {
      await fn();
    } catch (e) {
      set(errorText(e));
    } finally {
      pending(false);
    }
  }
  return {
    busy,
    run,
    reset: () => set(""),
    alert: error ? (
      <p role="alert" className="notice">
        {error}
      </p>
    ) : null,
  };
}
function atomic(input: string) {
  if (!/^\d{1,12}(\.\d{1,18})?$/.test(input) || parseUnits(input, 18) <= 0n)
    throw new Error("Enter a positive amount with up to 18 decimals.");
  return parseUnits(input, 18).toString();
}
function recipient(input: string) {
  if (!isAddress(input) || input === zeroAddress)
    throw new Error("Enter a valid BSC recipient.");
  return input.toLowerCase() as Address;
}
function CopyText({ value }: { value: string }) {
  const [copied, mark] = useState(false);
  return (
    <button
      className="btn"
      onClick={() =>
        navigator.clipboard
          .writeText(value)
          .then(() => {
            mark(true);
            setTimeout(() => mark(false), 1800);
          })
          .catch(() => mark(false))
      }
    >
      {copied ? <Check /> : <Clipboard />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
export function Invoices({ connect }: { connect: Connect }) {
  const [to, setTo] = useState(""),
    [amount, setAmount] = useState("2.00"),
    [terms, setTerms] = useState("");
  const [id, setId] = useState(""),
    [raw, setRaw] = useState("");
  const [proof, show] = useState<
    ProofResult & { match?: ReturnType<typeof matchInvoiceTerms> }
  >();
  const [created, remember] = useState<{
    id: string;
    ref: string;
    tx: Hex;
    opening: string;
  }>();
  const [settled, finish] = useState<Hex>();
  const openReview = useRiskReview(),
    settleReview = useRiskReview();
  const create = useRunState(),
    settle = useRunState();
  async function createInvoice() {
    if (!vault) throw new Error("No vault deployed.");
    const output = atomic(amount);
    // 私有开票原文使用独立随机盐，仅把摘要上链，用户可自行保留原文。
    const opening = JSON.stringify({
      reference: terms,
      salt: crypto.randomUUID(),
    });
    const payee = recipient(to);
    if (!terms.trim())
      throw new Error("Add a unique reference for the invoice.");
    openReview.requireReview();
    const { client, account } = await connect();
    const { request } = await rpc.simulateContract({
      abi,
      address: vault,
      account,
      functionName: "createInvoice",
      args: [
        keccak256(toHex(opening)),
        payee,
        BSC_ASSETS.USDT.assetId,
        output,
        "bsc",
        true,
        0n,
      ],
    });
    const tx = await client.writeContract(request);
    const mined = await rpc.waitForTransactionReceipt({
      hash: tx,
      confirmations: 3,
    });
    const event = parseEventLogs({
      abi,
      eventName: "InvoiceCreated",
      logs: mined.logs,
    }).find((e) => e.address.toLowerCase() === vault?.toLowerCase());
    if (mined.status !== "success" || !event)
      throw new Error("Invoice was not confirmed.");
    const id = String(event.args.invoiceId);
    remember({ id, ref: event.args.expectedReference, tx, opening });
    settleReview.reset();
    show(undefined);
    settle.reset();
    setId(id);
    finish(undefined);
  }
  function loadDemo() {
    if (!evidence.invoice || raw || id) return;
    settleReview.reset();
    settle.reset();
    show(undefined);
    finish(undefined);
    setId(evidence.invoice.id);
    setRaw(JSON.stringify(evidence.invoice.payment.receipt, null, 2));
  }
  const fileInput = useRef<HTMLInputElement>(null);
  // 只解析用户正在查看的文本。证明包是只读材料，不能借用原始回执的签名入口。
  const input = useMemo(() => {
    if (!raw || raw.length > bundleLimit) return;
    try {
      return JSON.parse(raw);
    } catch {
      return;
    }
  }, [raw]);
  const portable = isBundleInput(input);
  function editReceipt(text: string) {
    settleReview.reset();
    settle.reset();
    setRaw(text);
    show(undefined);
    finish(undefined);
  }
  async function importFile(file: File) {
    editReceipt("");
    if (file.size > bundleLimit)
      throw new Error("Choose a JSON file smaller than 128 KiB.");
    const text = await file.text();
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error("Choose a valid JSON file.");
    }
    if (!isBundleInput(value))
      throw new Error("Choose a complete proof bundle.");
    editReceipt(text);
  }
  async function verify() {
    show(undefined);
    if (!input || typeof input !== "object")
      throw new Error(
        "Enter valid receipt or proof bundle JSON (up to 128 KiB).",
      );
    // 先完成纯本地验签及包含验证，网络失败时仍保留这部分结果。
    const local = portable ? inspectBundle(input) : undefined;
    const result =
      local ??
      (await buildVerifiedReceiptBundle(input.receipt ?? input, undefined, {
        logBaseUrl: "/log",
      }));
    if (local) show(result);
    const invoiceId = id || local?.invoiceId;
    if (invoiceId) {
      if (local?.invoiceId && local.invoiceId !== invoiceId)
        throw new Error(
          "The entered invoice ID differs from the bundle. No invoice checked.",
        );
      if (local && !navigator.onLine)
        throw new Error(
          "Offline. Invoice terms and settlement are unchecked. Reconnect and verify again.",
        );
      let invoice;
      try {
        await getBlock();
        invoice = await readInvoice(invoiceId, local ? proofVault : vault);
      } catch (err) {
        if (local)
          throw new Error(
            "BSC invoice could not be read. Terms and settlement are unchecked.",
          );
        throw err;
      }
      const match = matchInvoiceTerms(
        invoice,
        result.terms,
        result.solidityProof.correlationId,
      );
      const checked = { ...result, match };
      show(checked);
      return checked;
    }
    show(result);
    return { ...result, match: undefined };
  }
  async function settleInvoice() {
    if (portable) throw new Error("Proof bundles are read only.");
    if (!vault || !/^[1-9]\d*$/.test(id))
      throw new Error("Enter a valid invoice ID.");
    settleReview.requireReview();
    const bundle = proof ?? (await verify());
    if (!bundle.match || bundle.match.alreadySettled)
      throw new Error(
        "Check the invoice ID and settlement status before signing.",
      );
    const { client, account } = await connect();
    // 写入前先 eth_call 运行同一笔核销，含全部条款和重放检查。
    const { request } = await rpc.simulateContract({
      abi,
      address: vault,
      account,
      functionName: "settleWithCheckpointAndReceipt",
      args: [
        BigInt(id),
        checkpointArgs(bundle.checkpoint),
        bundle.solidityProof,
      ],
    });
    const tx = await client.writeContract(request);
    if (
      (await rpc.waitForTransactionReceipt({ hash: tx, confirmations: 3 }))
        .status !== "success"
    )
      throw new Error("Settlement reverted.");
    finish(tx);
  }
  return (
    <>
      <Intro title="Invoice studio">
        Create an exact-output BSC invoice or settle one with a NEAR payment
        receipt.
      </Intro>
      <RiskNotice />
      {!vault && (
        <div className="notice">
          <FileCheck2 size={17} />
          Vault deployment pending. You can still verify a receipt without a
          wallet.
        </div>
      )}
      <div className="dashboard equal">
        <section className="card panel form">
          <h2>
            <FilePlus2 />
            New invoice
          </h2>
          <label>
            Recipient on BNB Chain
            <input
              value={to}
              placeholder="0x…"
              onChange={(e) => {
                openReview.reset();
                setTo(e.target.value.trim());
              }}
            />
          </label>
          <label>
            Amount · USDT
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                openReview.reset();
                setAmount(e.target.value);
              }}
            />
          </label>
          <label>
            Private invoice reference
            <input
              value={terms}
              placeholder="Purchase order or document digest"
              onChange={(e) => {
                openReview.reset();
                setTerms(e.target.value);
              }}
            />
          </label>
          <p>
            Only a salted reference hash is submitted. The recipient and exact
            amount are public. The invoice has no expiry.
          </p>
          {openReview.input}
          <button
            className="btn primary"
            disabled={
              !openReview.checked || !vault || create.busy || settle.busy
            }
            onClick={() => create.run(createInvoice)}
          >
            {create.busy ? "Confirming…" : "Create invoice"}
            <ArrowRight />
          </button>
          {create.alert}
          {created && (
            <>
              <a
                className="link"
                target="_blank"
                rel="noreferrer"
                href={scanner + "/tx/" + created.tx}
              >
                Invoice #{created.id} ↗
              </a>
              <p>
                <a
                  className="link"
                  href={
                    "data:application/json;charset=utf-8," +
                    encodeURIComponent(created.opening)
                  }
                  download={"private-invoice-" + created.id + ".json"}
                >
                  Save private reference and salt
                </a>{" "}
                before leaving.
              </p>
              <p>Send this exact payment reference to the payer</p>
              <div className="row">
                <code>{created.ref}</code>
                <CopyText value={created.ref} />
              </div>
            </>
          )}
        </section>
        <section className="card panel form">
          <div className="row flex-wrap">
            <h2>
              <FileCheck2 />
              Verify & settle
            </h2>
            {evidence.invoice && !raw && !id && (
              <button
                className="link"
                onClick={loadDemo}
                disabled={settle.busy || create.busy}
              >
                Load invoice #{evidence.invoice.id} <ArrowRight size={14} />
              </button>
            )}
          </div>
          <label>
            Invoice ID
            <input
              value={id}
              disabled={create.busy || settle.busy}
              onChange={(e) => {
                settleReview.reset();
                show(undefined);
                settle.reset();
                setId(e.target.value);
                finish(undefined);
              }}
              placeholder={
                portable &&
                typeof input.invoiceId === "string" &&
                /^[1-9]\d{0,77}$/.test(input.invoiceId)
                  ? "From bundle · #" + input.invoiceId
                  : "On-chain number"
              }
              inputMode="numeric"
            />
          </label>
          <label>
            NEAR PaymentReceipt
            <textarea
              disabled={create.busy || settle.busy}
              rows={5}
              value={raw}
              placeholder="Paste the receipt JSON with opening and terms"
              onChange={(e) => editReceipt(e.target.value)}
            />
          </label>
          <div className="bundle-import">
            <input
              hidden
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              aria-label="Proof bundle JSON file"
              disabled={create.busy || settle.busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void settle.run(() => importFile(file));
              }}
            />
            <button
              className="link"
              onClick={() => fileInput.current?.click()}
              disabled={create.busy || settle.busy}
            >
              <Upload size={15} />
              Import proof bundle (.json)
            </button>
            <small>
              Or paste the JSON above. Bundles verify offline in this browser.
              An invoice ID in the file or form adds a live BSC terms check.
            </small>
          </div>
          {portable ? (
            <p className="bundle-note">
              Read-only bundle
              {typeof input.invoiceId === "string" &&
              /^[1-9]\d{0,77}$/.test(input.invoiceId)
                ? " · Invoice #" + input.invoiceId
                : ""}
              . The signature covers the BSC transaction hash. The NEAR
              transaction ID is a separate reference.
            </p>
          ) : (
            <p>
              Enter an ID to match the invoice terms. Without one, only log
              inclusion is checked. Settlement publishes the receipt, reference
              and proof on BNB Chain.
            </p>
          )}
          {!portable && settleReview.input}
          <div className="actions">
            <button
              className="btn"
              disabled={create.busy || settle.busy || !raw}
              onClick={() => settle.run(verify)}
            >
              {portable && settle.busy ? "Checking…" : "Verify proof"}
            </button>
            {!portable && (
              <button
                className="btn primary"
                disabled={
                  create.busy ||
                  !settleReview.checked ||
                  !!settled ||
                  proof?.match?.alreadySettled ||
                  !vault ||
                  !raw ||
                  !id ||
                  settle.busy
                }
                onClick={() => settle.run(settleInvoice)}
              >
                {settle.busy ? "Verifying…" : "Settle on BSC"}
                <ArrowRight />
              </button>
            )}
          </div>
          {proof && (
            <>
              <p className="positive">
                {portable &&
                  "Offline proof verified · Witness signature + RFC 6962"}
                {!portable && "Inclusion verified"} · Leaf #
                {String(proof.solidityProof.leafIndex)} ·{" "}
                {proof.solidityProof.inclusionProof.length} siblings
              </p>
              {proof.match && (
                <p className="positive" role="status">
                  {portable && "Live BSC · "}Invoice #{id || input.invoiceId}{" "}
                  terms matched
                  {proof.match.alreadySettled
                    ? " · Already settled with this receipt"
                    : ""}
                </p>
              )}
              {portable && !id && !input.invoiceId && (
                <p>No invoice ID. Only the signed receipt was verified.</p>
              )}
            </>
          )}
          {settle.alert}
          {proof && <pre>{JSON.stringify(proof.terms, null, 2)}</pre>}
          {settled && (
            <a
              className="link"
              target="_blank"
              rel="noreferrer"
              href={scanner + "/tx/" + settled}
            >
              Settlement confirmed ↗
            </a>
          )}
        </section>
      </div>
    </>
  );
}

type Row = { address: string; amount: string };
// 预填地址仅用于规划预览，规划器不能发送付款。
export function Payroll() {
  const [rows, update] = useState<Row[]>([
    { address: "0x" + "1".repeat(40), amount: "2.13" },
    { address: "0x" + "2".repeat(40), amount: "2.60" },
  ]);
  const [delay, setDelay] = useState(45),
    [buffer, setBuffer] = useState(30),
    [seed, shuffle] = useState(0);
  const [policy, showPolicy] = useState(false);
  const plan = useMemo(() => {
    try {
      return buildAntiCorrelationPayrollPlan(
        rows.map((r, i) => ({
          label: "Payee " + (i + 1),
          address: recipient(r.address),
          amountUsdt: Number(r.amount),
        })),
        {
          minDelaySec: delay,
          maxDelaySec: delay * 4,
          bufferRatio: buffer / 100,
          customPreview: true,
        },
      );
    } catch {
      return undefined;
    }
  }, [rows, delay, buffer, seed]);
  const a = plan?.assessment;
  function change(row: number, key: keyof Row, value: string) {
    update(rows.map((r, i) => (i === row ? { ...r, [key]: value } : r)));
  }
  return (
    <>
      <Intro title="Batch payroll">
        Plan one private deposit and staggered withdrawals. No funds move in
        this planner.
      </Intro>
      <div className="dashboard">
        <section className="card panel form">
          <div className="row">
            <h2>
              <Users />
              Recipients
            </h2>
            <button
              className="btn"
              disabled={rows.length >= 20}
              onClick={() => update([...rows, { address: "", amount: "" }])}
            >
              <Plus />
              Add payee
            </button>
          </div>
          <p>
            Replace the sample addresses with distinct BSC addresses. Amounts
            use up to six decimal places.
          </p>
          {rows.map((r, i) => (
            <div className="payee" key={i}>
              <label>
                Payee {i + 1}
                <input
                  placeholder="0x…"
                  value={r.address}
                  onChange={(e) => change(i, "address", e.target.value.trim())}
                />
              </label>
              <label>
                USDT
                <input
                  type="number"
                  min="0.000001"
                  step="0.01"
                  placeholder="0.00"
                  value={r.amount}
                  onChange={(e) => change(i, "amount", e.target.value)}
                />
              </label>
              <button
                disabled={rows.length <= 2}
                aria-label={"Remove payee " + (i + 1)}
                onClick={() => update(rows.filter((_, j) => j !== i))}
              >
                <Trash2 size={17} />
              </button>
            </div>
          ))}
          <label>
            Random delay · {delay}–{delay * 4}s
            <input
              type="range"
              min="10"
              max="600"
              step="5"
              value={delay}
              onChange={(e) => setDelay(+e.target.value)}
            />
          </label>
          <label>
            Buffer target · {buffer}%
            <input
              type="range"
              min="5"
              max="80"
              step="5"
              value={buffer}
              onChange={(e) => setBuffer(+e.target.value)}
            />
          </label>
          {a && (
            <div className="summary">
              <div className="row">
                Planned deposit <b>{a.recommendedDepositUsdt} USDT</b>
              </div>
              <p>
                {a.totalPayoutUsdt} payout + {a.retainedBufferUsdt} buffer +
                maximum fees (rounded). Minimum buffer 1.37 USDT.
              </p>
            </div>
          )}
        </section>
        <section className="card panel form">
          <h2>
            <Route />
            Payment visibility · §7.1
          </h2>
          {!a ? (
            <p className="notice">
              Enter distinct addresses and valid USDT amounts.
            </p>
          ) : (
            <>
              <div className="summary">
                <div className="row">
                  Planned deposits <b>1</b>
                </div>
                <div className="row">
                  Individual payouts <b>{plan?.items.length}</b>
                </div>
                <div className="row">
                  First to last dispatch <b>{a.dispatchSpreadSeconds} s</b>
                </div>
              </div>
              <p>
                Each receipt covers one payment and omits the payer address. BSC
                still shows amounts, recipients and timing.
              </p>
              <div className="row">
                <h2>Dispatch order</h2>
                <button className="btn" onClick={() => shuffle(seed + 1)}>
                  <RefreshCw />
                  Shuffle
                </button>
              </div>
              {plan?.items.map((item) => (
                <div className="row payout" key={item.index}>
                  <code>{item.etaOffsetLabel}</code>
                  {item.label}
                  <b>{item.amountUsdt} USDT</b>
                </div>
              ))}
              <button
                className="btn primary"
                onClick={() => showPolicy(!policy)}
              >
                <KeyRound />
                {policy ? "Hide policy" : "Preview policy"}
              </button>
              <div className="findings">
                <h3>Privacy findings</h3>
                {a.findings.map((f) => (
                  <details key={f.factor}>
                    <summary>{f.factor}</summary>
                    <p>{f.naiveStatus}</p>
                    <p>{f.sealPayMitigation}</p>
                  </details>
                ))}
                <h3>Remaining risks</h3>
                <ul>
                  {a.honestDisclosures.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
              {policy && plan && (
                <>
                  <p>
                    Preview only. The operator schedules the batch. These limits
                    cover your selection including up to 0.08 USDT per payout in
                    fees. This preview cannot change the signed demo policy.
                  </p>
                  <pre>
                    {JSON.stringify(plan.recommendedAgentPolicy, null, 2)}
                  </pre>
                  <CopyText
                    value={JSON.stringify(plan.recommendedAgentPolicy, null, 2)}
                  />
                </>
              )}
            </>
          )}
        </section>
      </div>
      <RiskNotice />
      <div className="notice">
        <ShieldCheck size={19} />
        BSC exposes recipients, amounts and timing. The permissioned Private
        Shard reduces direct links, but distinctive amounts and timing can still
        reveal relationships.
      </div>
    </>
  );
}
export function OneClick({
  connect,
  account,
}: {
  connect: Connect;
  account?: Address;
}) {
  const [amount, change] = useState("10"),
    [reverse, flip] = useState(false);
  const [quote, setQuote] =
    useState<Awaited<ReturnType<typeof fetchLiveBscDryQuote>>>();
  const [view, setView] = useState<{
    owner: Address;
    balances: { tokenId: string; available: string }[];
    salt: string;
  }>();
  const loginReview = useRiskReview();
  const auth = useRunState(),
    pricing = useRunState();
  const generation = useRef(0);
  const prior = useRef(account);
  // 第一次连接也会设置账户。仅撤销已经被替换或断开的会话。
  useEffect(() => {
    if (prior.current && prior.current !== account) {
      generation.current++;
      setView(undefined);
    }
    prior.current = account;
  }, [account]);
  useEffect(() => {
    const p = provider();
    const cancel = () => {
      generation.current++;
      setView(undefined);
    };
    p?.on?.("accountsChanged", cancel);
    p?.on?.("chainChanged", cancel);
    return () => {
      generation.current++;
      p?.removeListener?.("accountsChanged", cancel);
      p?.removeListener?.("chainChanged", cancel);
    };
  }, []);
  const from = reverse ? BSC_ASSETS.USDC : BSC_ASSETS.USDT,
    to = reverse ? BSC_ASSETS.USDT : BSC_ASSETS.USDC;
  async function getQuote() {
    setQuote(undefined);
    // 报价不需要用户地址，用独立占位收款地址避免泄露已连接账户。
    setQuote(
      await fetchLiveBscDryQuote({
        amountAtomic: atomic(amount),
        recipient: "0x" + "1".repeat(40),
        originAsset: from.assetId,
        destinationAsset: to.assetId,
      }),
    );
  }
  async function balances() {
    loginReview.requireReview();
    setView(undefined);
    const cycle = ++generation.current;
    const { client, account: owner } = await connect();
    const active = async () => {
      if (cycle !== generation.current) return false;
      // 重新读取当前注入的钱包，避免复用旧 provider 绑定的方法。
      const current = provider();
      if (!current) return false;
      const [selected] = await current.request({ method: "eth_accounts" });
      return (
        cycle === generation.current &&
        selected?.toLowerCase() === owner.toLowerCase() &&
        Number(await current.request({ method: "eth_chainId" })) === 56 &&
        cycle === generation.current
      );
    };
    if (!(await active())) return;
    const { payload, saltHex } = await buildErc191AuthMessage(owner);
    if (!(await active())) return;
    const signature = await client.signMessage({
      account: owner,
      message: payload,
    });
    if (!(await active())) return;
    const session = await authenticate1ClickWithErc191(payload, signature);
    if (!(await active())) return;
    const result = await fetch1ClickConfidentialBalances(session.accessToken);
    if (await active())
      setView({ owner, balances: result.balances, salt: saltHex });
  }
  return (
    <>
      <Intro title="1Click self-service">
        Estimate a stablecoin conversion or sign in to view your own private
        balance.
      </Intro>
      <RiskNotice />
      <div className="dashboard equal">
        <section className="card panel form">
          <h2>
            <ArrowDownUp />
            Live quote
          </h2>
          <label>
            From · BSC {from.symbol}
            <input
              value={amount}
              disabled={pricing.busy}
              onChange={(e) => {
                change(e.target.value);
                setQuote(undefined);
              }}
              inputMode="decimal"
            />
          </label>
          <button
            className="btn self-center"
            disabled={pricing.busy}
            onClick={() => {
              flip(!reverse);
              setQuote(undefined);
              pricing.reset();
            }}
          >
            <ArrowDownUp />
            Swap direction
          </button>
          <label>
            To · BSC {to.symbol}
            <output>{quote?.amountOutFormatted ?? "—"}</output>
          </label>
          <p>
            {quote ? "Estimated delivery in " + quote.timeEstimate + "s. " : ""}
            Public dry quote · 1% slippage tolerance. No deposit or swap is
            created.
          </p>
          <button
            className="btn primary"
            disabled={pricing.busy}
            onClick={() => pricing.run(getQuote)}
          >
            {pricing.busy ? "Fetching…" : "Get live quote"}
            <ArrowRight />
          </button>
          {pricing.alert}
        </section>
        <section className="card panel form">
          <h2>
            <Fingerprint />
            Confidential balance
          </h2>
          <div className="summary">
            <h2>
              <ShieldCheck />
              EIP-191 sign-in
            </h2>
            <p>
              MetaMask signs an empty list of intents using the current salt
              from intents.near. The challenge expires in five minutes. No
              approval or transfer is requested.
            </p>
          </div>
          <p>
            Sign in for each refresh. Session tokens stay in memory only during
            this request.
          </p>
          {loginReview.input}
          <button
            className="btn primary"
            disabled={!loginReview.checked || auth.busy}
            onClick={() => auth.run(balances)}
          >
            <Wallet />
            {auth.busy ? "Signing in…" : "Sign & check balance"}
          </button>
          {auth.alert}
          {account && view && view.owner === account && (
            <>
              <p>
                {short(account)} · Salt {view.salt}
              </p>
              {!view.balances.length ? (
                <p>No private balances.</p>
              ) : (
                view.balances.map((b) => {
                  const token = Object.values(BSC_ASSETS).find(
                    (t) => t.assetId === b.tokenId,
                  );
                  return (
                    <div className="row" key={b.tokenId}>
                      <code title={b.tokenId}>
                        {token?.symbol ?? short(b.tokenId)}
                      </code>
                      <b>
                        {token
                          ? formatUnits(BigInt(b.available), token.decimals)
                          : b.available + " atomic units"}
                      </b>
                    </div>
                  );
                })
              )}
            </>
          )}
        </section>
      </div>
    </>
  );
}

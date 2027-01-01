import { useEffect, useState } from "react";
import {
  CircleCheck,
  CircleX,
  Eye,
  ListChecks,
  LoaderCircle,
} from "lucide-react";
import { formatUnits } from "viem";
import { compareOrder, errorText, evidence, short } from "./chain";
import { money, receiptPreview } from "./receiptDisplay";

type Answer = Awaited<ReturnType<typeof compareOrder>>;

// 一次只展示一张回执的明细，保留两个按钮上各自的比对结果。
export function OrderCheck() {
  const [active, select] = useState<number>();
  const [answers, setAnswers] = useState<(Answer | undefined)[]>([]);
  const [busy, pending] = useState(false);
  const [error, fail] = useState("");
  const { invoice, payroll } = evidence;
  // 静态站点先加载入口再渲染组件，浏览器初次定位时挑战区可能尚未挂载。
  useEffect(() => {
    if (location.hash === "#order-check")
      document.getElementById("order-check")?.scrollIntoView();
  }, []);
  if (invoice?.id !== "1" || !payroll[0]) return null;
  const records = [invoice.payment, payroll[0]];
  const result = active === undefined ? undefined : answers[active];
  async function check(i: number) {
    select(i);
    pending(true);
    fail("");
    const next = answers.slice();
    next[i] = undefined;
    try {
      next[i] = await compareOrder(records[i]);
    } catch (e) {
      fail(errorText(e));
    } finally {
      setAnswers(next);
      pending(false);
    }
  }
  return (
    <section
      id="order-check"
      className="order-check card"
      aria-labelledby="order-heading"
    >
      <div className="order-heading">
        <div>
          <h2 id="order-heading">
            <ListChecks />
            Would you release this order?
          </h2>
          <p>
            Two real payments. Check each signed receipt against invoice #1 on
            BSC.
          </p>
        </div>
        <div className="order-buttons">
          {records.map((p, i) => {
            const label = i === 0 ? "A" : "B";
            const amount = receiptPreview(p)?.amount ?? "—";
            const previous = answers[i];
            return (
              <button
                key={p.tx}
                className="btn"
                aria-pressed={i === active}
                disabled={busy}
                onClick={() => check(i)}
              >
                {busy && i === active ? (
                  <LoaderCircle className="animate-spin" />
                ) : previous?.settlement ? (
                  <CircleCheck className="positive" />
                ) : previous ? (
                  <CircleX className="mismatch" />
                ) : null}
                Check Receipt {label} ({amount} USDT)
              </button>
            );
          })}
        </div>
      </div>
      <div aria-live="polite">
        {busy ? (
          <p className="checking-order">
            Checking the Witness signature, log proof, BSC transfer and invoice…
          </p>
        ) : error ? (
          <p className="notice" role="alert">
            Verification incomplete. Hold the order. {error}
          </p>
        ) : (
          result && (
            <div className="order-result">
              <div>
                <strong className={result.settlement ? "positive" : "mismatch"}>
                  {result.settlement ? <CircleCheck /> : <CircleX />}
                  {result.settlement
                    ? "Safe to release order"
                    : "Do not release order"}
                </strong>
                <p>
                  {result.settlement
                    ? "Invoice #1 settled with this receipt."
                    : "This payment belongs to a different recipient."}
                </p>
                <small>
                  Receipt {active === 0 ? "A · Merchant" : "B · Alice"} · Leaf #
                  {String(result.leaf)}
                </small>
                <div className="order-proof positive">
                  <CheckLine text="Witness signature" />
                  <CheckLine text="RFC 6962 inclusion" />
                  <CheckLine text="BSC transfer" />
                </div>
              </div>
              <table aria-label="Invoice terms comparison">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Invoice #1</th>
                    <th>Receipt {active === 0 ? "A" : "B"}</th>
                  </tr>
                </thead>
                <tbody>
                  {result.fields.map(({ label, expected, actual }) => {
                    const match = expected === actual;
                    const display = (value: string) =>
                      label === "Exact amount"
                        ? money(formatUnits(BigInt(value), 18)) + " USDT"
                        : label === "Recipient"
                          ? short(value)
                          : value;
                    return (
                      <tr
                        key={label}
                        className={match ? "matched" : "mismatch"}
                      >
                        <th scope="row">
                          <span>
                            {match ? (
                              <CircleCheck aria-label="Matched" />
                            ) : (
                              <CircleX aria-label="Mismatch" />
                            )}
                            {label}
                          </span>
                        </th>
                        <td>
                          <code title={expected}>{display(expected)}</code>
                        </td>
                        <td>
                          <code title={actual}>{display(actual)}</code>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <small>
                Signed receipt verification and live BSC invoice comparison. The
                four contract revert tests are counted separately.
              </small>
            </div>
          )
        )}
      </div>
    </section>
  );
}

function CheckLine({ text }: { text: string }) {
  return (
    <span>
      <CircleCheck size={14} />
      {text} · PASS
    </span>
  );
}

const roles = [
  [
    "Payer",
    "Funding wallet, plan, recipients, receipts and remaining balance.",
    "The receipt does not reveal how a recipient later uses the funds.",
  ],
  [
    "Merchant",
    "Own payout, sender on BSC, invoice reference and settlement proof.",
    "The receipt omits the treasury address, private balance and other payments.",
  ],
  [
    "Public Observer",
    "Deposit, transfers, amounts, timestamps and published settlement data.",
    "The payout does not name the funding wallet. Public clues can still link them.",
  ],
  [
    "Provider",
    "Operators may see private balances and routing data. Solvers see their orders.",
    "Access depends on the service role. A payment alone does not disclose the private invoice opening.",
  ],
] as const;

export function Visibility() {
  const [tab, change] = useState(0);
  const [role, choose] = useState(0);
  return (
    <section className="card visibility" aria-labelledby="visibility-title">
      <div className="row">
        <h2 id="visibility-title">
          <Eye />
          Payment visibility
        </h2>
        <div className="switch" role="group" aria-label="Privacy view">
          {["Direct USDT Transfer vs SealPay", "Who sees what?"].map(
            (label, i) => (
              <button
                key={label}
                aria-pressed={tab === i}
                className={tab === i ? "selected" : ""}
                onClick={() => change(i)}
              >
                {label}
              </button>
            ),
          )}
        </div>
      </div>
      {tab === 1 ? (
        <div className="roles">
          <div role="group" aria-label="Payment roles">
            {roles.map(([name], i) => (
              <button
                key={name}
                className="btn"
                aria-pressed={role === i}
                onClick={() => choose(i)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="role-scope" aria-live="polite">
            <p>
              <b>Visible to {roles[role][0]}</b>
              {roles[role][1]}
            </p>
            <p>
              <b>Limits</b>
              {roles[role][2]}
            </p>
          </div>
        </div>
      ) : (
        <table aria-label="Public transfer visibility">
          <thead>
            <tr>
              <th>Public record</th>
              <th>Direct USDT transfer</th>
              <th>SealPay · Invoice #1</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Treasury address</th>
              <td>Visible as the direct sender</td>
              <td>
                Shared bridge sender on the payout. Treasury omitted from the
                receipt.
              </td>
            </tr>
            <tr>
              <th scope="row">Recipient, amount &amp; time</th>
              <td>Public on BSC</td>
              <td>Public on BSC · 2.00 USDT to the merchant</td>
            </tr>
            <tr>
              <th scope="row">Other activity</th>
              <td>Sender history is public</td>
              <td>
                No balance or payroll list in the receipt. Funding transactions
                remain public.
              </td>
            </tr>
          </tbody>
        </table>
      )}
      <small>
        <b>§7.1</b> This demo publishes the linked transactions. One shared
        sender and a 24-minute window make timing and amount correlations
        possible.
      </small>
    </section>
  );
}

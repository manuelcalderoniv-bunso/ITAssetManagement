import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { apiGet, apiSend, unwrap, unwrapList } from "../api/client";
import { getUser } from "../hooks/useAuth";
import { canDecideRfq } from "../utils/roles";

const STATUS_BADGE = { Draft: "badge-gray", Sent: "badge-blue", Awarded: "badge-green", Cancelled: "badge-red" };
const TABS = ["All", "Draft", "Sent", "Awarded", "Cancelled"];
const EMPTY_FORM = { title: "", details: "", qty: "1", replyBy: "", prId: "" };
const EMPTY_REPLY = { unitPrice: "", deliveryDays: "", validUntil: "", notes: "" };

const labelStyle = { display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "#64748b" };

const head = (label, right) => (
  <th className="col-head">
    <span className="col-head-btn" style={{ cursor: "default", justifyContent: right ? "flex-end" : undefined }}>
      <span>{label}</span>
    </span>
  </th>
);

const money = (n) => (n === null || n === undefined ? "—" : `₱${Number(n).toLocaleString("en-PH", { minimumFractionDigits: 2 })}`);
const todayStr = () => new Date().toLocaleDateString("en-CA");
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function friendly(message = "") {
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "Cannot reach the server. Start the backend (npm run dev) and refresh.";
  if (/\(401\)/.test(message)) return "Your session has expired. Sign out and sign in again.";
  if (/\(403\)/.test(message)) return "Your role cannot open Request for Quotation.";
  if (/\(404\)|\(500\)/.test(message)) return "Request for Quotation is not set up yet. Run rfq.sql in pgAdmin and restart the backend.";
  return message || "Something went wrong.";
}

// ---------------------------------------------------------------- printing

const PRINT_CSS = `
  body{font-family:Arial,sans-serif;padding:32px;color:#0f172a}
  h1{font-size:22px;margin:0 0 2px;letter-spacing:1px}h2{font-size:15px;margin:18px 0 6px}p{margin:0 0 14px;color:#64748b;font-size:13px}
  table{border-collapse:collapse;width:100%;margin-bottom:12px}td,th{border:1px solid #cbd5e1;padding:7px 9px;font-size:13px;text-align:left;vertical-align:top}
  th{background:#f1f5f9}.kv td:first-child{width:22%;background:#f1f5f9;font-weight:600}.r{text-align:right}.win td{font-weight:700;background:#f0fdf4}
  .sig{display:flex;gap:40px;margin-top:60px}.sig div{flex:1;border-top:1px solid #0f172a;padding-top:6px;font-size:12px}
`;

function printRfq(r) {
  const w = window.open("", "_blank", "width=900,height=1000");
  if (!w) return false;
  const replied = r.quotes.filter((q) => q.replied);
  const compare = replied.length
    ? `<h2>Quotations received</h2><table><thead><tr><th>Vendor</th><th class="r">Unit price</th><th class="r">Total</th><th>Delivery</th><th>Valid until</th><th>Notes</th></tr></thead><tbody>${
        replied.map((q) => `<tr${q.id === r.awardedQuoteId ? ' class="win"' : ""}><td>${esc(q.vendor)}${q.id === r.awardedQuoteId ? " (awarded)" : ""}</td>
          <td class="r">${esc(money(q.unitPrice))}</td><td class="r">${esc(money(q.total))}</td>
          <td>${q.deliveryDays === null ? "" : esc(q.deliveryDays) + " days"}</td><td>${esc(q.validUntil)}</td><td>${esc(q.notes)}</td></tr>`).join("")
      }</tbody></table>`
    : "";
  w.document.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.rfqNo)}</title><style>${PRINT_CSS}</style></head><body>
      <h1>REQUEST FOR QUOTATION</h1><p>Dizon Farms Produce, Inc. · Procurement</p>
      <table class="kv"><tr><td>RFQ No.</td><td>${esc(r.rfqNo)}</td><td>Printed</td><td>${esc(todayStr())}</td></tr>
        <tr><td>Reply by</td><td>${esc(r.replyBy)}</td><td>Purchase request</td><td>${esc(r.prNo)}</td></tr></table>
      <table><thead><tr><th>Item</th><th class="r">Quantity</th><th>Details / specifications</th></tr></thead>
        <tbody><tr><td>${esc(r.title)}</td><td class="r">${esc(r.qty)}</td><td>${esc(r.details)}</td></tr></tbody></table>
      <p>Please send your best price, delivery time and validity of your offer${r.replyBy ? ` on or before ${esc(r.replyBy)}` : ""} to:</p>
      <table><thead><tr><th>Vendor</th><th>Contact</th></tr></thead><tbody>${
        r.quotes.map((q) => `<tr><td>${esc(q.vendor)}</td><td>${esc(q.contact)}</td></tr>`).join("") || '<tr><td colspan="2">&nbsp;</td></tr>'
      }</tbody></table>
      ${compare}
      <div class="sig"><div>Prepared by</div><div>Approved by</div></div></body></html>`
  );
  w.document.close();
  w.focus();
  w.print();
  return true;
}

// ---------------------------------------------------------------- page

export default function RequestForQuotation() {
  const decide = canDecideRfq(getUser()?.role);
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get("rfq")) || null;

  const [rfqs, setRfqs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("All");
  const [search, setSearch] = useState("");

  const [detail, setDetail] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [openPrs, setOpenPrs] = useState([]);

  const [vendorForm, setVendorForm] = useState({ vendor: "", contact: "" });
  const [replyFor, setReplyFor] = useState(null);
  const [reply, setReply] = useState(EMPTY_REPLY);

  const fail = (err) => setError(friendly(err.message));

  const loadList = async () => {
    try {
      setLoading(true);
      setRfqs(unwrapList(await apiGet("/rfq/rfqs?status=all")));
      setError("");
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id) => {
    try {
      setDetail(unwrap(await apiGet(`/rfq/rfqs/${id}`)));
    } catch (err) {
      fail(err);
    }
  };

  useEffect(() => {
    loadList();
  }, []);

  useEffect(() => {
    setDetail(null);
    setReplyFor(null);
    if (openId) loadDetail(openId);
  }, [openId]);

  const counts = useMemo(() => {
    const c = { All: rfqs.length };
    TABS.slice(1).forEach((t) => (c[t] = rfqs.filter((r) => r.status === t).length));
    return c;
  }, [rfqs]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rfqs.filter((r) => {
      if (tab !== "All" && r.status !== tab) return false;
      if (!q) return true;
      return [r.rfqNo, r.title, r.prNo].filter(Boolean).some((v) => String(v).toLowerCase().includes(q));
    });
  }, [rfqs, tab, search]);

  // ------------------------------------------------------------ form

  const openForm = async (r) => {
    if (r) {
      setEditingId(r.id);
      setForm({ title: r.title, details: r.details ?? "", qty: String(r.qty), replyBy: r.replyBy ?? "", prId: r.prId ? String(r.prId) : "" });
    } else {
      setEditingId(null);
      setForm(EMPTY_FORM);
    }
    setShowForm(true);
    try {
      setOpenPrs(unwrapList(await apiGet("/procurement/requests?status=open")));
    } catch {
      setOpenPrs([]); // linking a purchase request is optional
    }
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
  };

  // Picking a purchase request fills in the item for you.
  const pickPr = (value) => {
    const pr = openPrs.find((p) => String(p.id) === value);
    setForm((f) => ({
      ...f,
      prId: value,
      ...(pr && !editingId ? { title: pr.itemDescription, qty: String(pr.qty), details: pr.purpose ?? "" } : {}),
    }));
  };

  const saveForm = async () => {
    if (!form.title.trim()) {
      setError("Item is required.");
      return;
    }
    const body = { title: form.title.trim(), details: form.details, qty: Number(form.qty), replyBy: form.replyBy, prId: form.prId === "" ? null : Number(form.prId) };
    try {
      let id = editingId;
      if (editingId) await apiSend(`/rfq/rfqs/${editingId}`, "PUT", body);
      else id = unwrap(await apiSend("/rfq/rfqs", "POST", body)).id;
      closeForm();
      setError("");
      await loadList();
      setParams({ rfq: String(id) });
      if (id === openId) await loadDetail(id);
    } catch (err) {
      fail(err);
    }
  };

  // ------------------------------------------------------------ actions

  const act = async (path, method, body, message) => {
    try {
      const res = await apiSend(path, method, body);
      setError("");
      setNotice(message ?? "");
      await Promise.all([loadList(), loadDetail(detail.id)]);
      return res;
    } catch (err) {
      fail(err);
      return null;
    }
  };

  const addVendor = async () => {
    if (!vendorForm.vendor.trim()) return setError("Vendor name is required.");
    const res = await act(`/rfq/rfqs/${detail.id}/vendors`, "POST", { vendor: vendorForm.vendor.trim(), contact: vendorForm.contact }, "");
    if (res) setVendorForm({ vendor: "", contact: "" });
  };

  const removeVendor = (q) => confirm(`Remove ${q.vendor} from this request?`) && act(`/rfq/rfqs/${detail.id}/vendors/${q.id}`, "DELETE", undefined, "");
  const send = () => act(`/rfq/rfqs/${detail.id}/send`, "POST", {}, "Sent. Record each vendor's reply as it arrives.");

  const cancel = () => {
    const reason = prompt(`Reason for cancelling ${detail.rfqNo}?`);
    if (reason === null) return;
    if (!reason.trim()) return setError("A reason is required to cancel.");
    return act(`/rfq/rfqs/${detail.id}/cancel`, "POST", { reason: reason.trim() }, "Cancelled.");
  };

  const startReply = (q) => {
    setReplyFor(q.id);
    setReply(q.replied
      ? { unitPrice: String(q.unitPrice), deliveryDays: q.deliveryDays === null ? "" : String(q.deliveryDays), validUntil: q.validUntil ?? "", notes: q.notes ?? "" }
      : EMPTY_REPLY);
  };

  const saveReply = async () => {
    if (reply.unitPrice === "") return setError("Enter the unit price the vendor quoted.");
    const res = await act(`/rfq/rfqs/${detail.id}/quotes/${replyFor}`, "PUT", reply, "Reply recorded.");
    if (res) setReplyFor(null);
  };

  const award = async (q) => {
    if (!confirm(`Award ${detail.rfqNo} to ${q.vendor} at ${money(q.total)}?${detail.prNo ? ` ${detail.prNo} will be updated with this vendor and price.` : ""}`)) return;
    const res = await act(`/rfq/rfqs/${detail.id}/award`, "POST", { quoteId: q.id }, "");
    if (res) setNotice(`Awarded to ${q.vendor}.${res.purchaseRequestUpdated ? ` ${detail.prNo} now shows this vendor and price.` : ""}`);
  };

  const print = (r) => {
    if (!printRfq(r)) setError("The print window was blocked. Allow pop-ups for this site and try again.");
  };

  // ------------------------------------------------------------ render

  const errorBox = error ? (
    <div className="state-error">
      <span>⚠️</span>
      <span>{error}</span>
    </div>
  ) : null;
  const noticeBox = notice ? <div className="panel" style={{ marginBottom: 14, background: "#f0fdf4" }}>{notice}</div> : null;

  const formPanel = showForm ? (
    <div className="panel" style={{ marginBottom: 20 }}>
      <h3>{editingId ? "Edit request for quotation" : "New request for quotation"}</h3>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <select aria-label="Purchase request" value={form.prId} onChange={(e) => pickPr(e.target.value)}>
          <option value="">No purchase request</option>
          {openPrs.map((p) => (<option key={p.id} value={p.id}>{p.prNo} · {p.itemDescription}</option>))}
        </select>
        <input aria-label="Item" placeholder="Item" style={{ minWidth: 240 }} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <label style={labelStyle}>
          Qty
          <input aria-label="Qty" type="number" min="1" style={{ width: 80 }} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
        </label>
        <label style={labelStyle}>
          Reply by
          <input aria-label="Reply by" type="date" min={todayStr()} value={form.replyBy} onChange={(e) => setForm({ ...form, replyBy: e.target.value })} />
        </label>
        <input aria-label="Details" placeholder="Details / specifications" style={{ minWidth: 300 }} value={form.details} onChange={(e) => setForm({ ...form, details: e.target.value })} />
        <button type="button" onClick={saveForm}>{editingId ? "Update Request" : "Save Request"}</button>
        <button type="button" className="btn-ghost" onClick={closeForm}>Cancel form</button>
      </div>
    </div>
  ) : null;

  // ---- detail view
  if (openId) {
    if (!detail) return (<>{errorBox}<div className="panel"><div className="skeleton skeleton-line" /></div></>);
    const r = detail;
    const open = r.status === "Draft" || r.status === "Sent";
    return (
      <>
        <button className="btn-ghost btn-mini" onClick={() => { setParams({}); setNotice(""); }}>← Back to list</button>
        <h1 style={{ marginTop: 10 }}>
          {r.rfqNo} <span className={`badge ${STATUS_BADGE[r.status] ?? "badge-gray"}`}>{r.status}</span>
        </h1>
        <p className="page-sub">
          {r.title} · quantity {r.qty}{r.replyBy ? ` · reply by ${r.replyBy}` : ""}{r.prNo ? ` · for ${r.prNo}` : ""}
          {r.details ? ` · ${r.details}` : ""}
        </p>
        {r.status === "Cancelled" && r.cancelReason ? <div className="state-error"><span>✕</span><span>Cancelled: {r.cancelReason}</span></div> : null}
        {errorBox}
        {noticeBox}

        <div className="panel assets-toolbar">
          {open ? <button className="btn-ghost" onClick={() => openForm(r)}>Edit</button> : null}
          {r.status === "Draft" ? <button onClick={send}>Send to vendors</button> : null}
          {decide && open ? <button className="btn-danger" onClick={cancel}>Cancel request</button> : null}
          <button className="btn-ghost" onClick={() => print(r)}>Print</button>
        </div>

        {formPanel}

        <div className="panel" style={{ marginBottom: 20 }}>
          <h3>Vendors and quotations</h3>
          {r.quotes.length === 0 ? (
            <div className="state-empty">No vendors yet. Add the vendors you will ask for a price.</div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>{head("Vendor")}{head("Unit price", true)}{head("Total", true)}{head("Delivery")}{head("Valid until")}{head("Notes")}{head("Status")}{head("Actions")}</tr>
                </thead>
                <tbody>
                  {r.quotes.map((q) => (
                    <tr key={q.id} style={q.id === r.awardedQuoteId ? { background: "#f0fdf4" } : undefined}>
                      <td><strong>{q.vendor}</strong>{q.contact ? <div style={{ fontSize: 12, color: "#94a3b8" }}>{q.contact}</div> : null}</td>
                      <td style={{ textAlign: "right" }}>{money(q.unitPrice)}</td>
                      <td style={{ textAlign: "right", fontWeight: 600 }}>{money(q.total)}</td>
                      <td>{q.deliveryDays === null ? "—" : `${q.deliveryDays} days`}</td>
                      <td>{q.validUntil ?? "—"}</td>
                      <td>{q.notes ?? "—"}</td>
                      <td>
                        {q.replied ? <span className="badge badge-blue">Replied</span> : <span className="badge badge-gray">Waiting</span>}{" "}
                        {q.id === r.lowestQuoteId && r.quotes.filter((x) => x.replied).length > 1 ? <span className="badge badge-green">Lowest</span> : null}{" "}
                        {q.id === r.awardedQuoteId ? <span className="badge badge-green">Awarded</span> : null}
                      </td>
                      <td>
                        <div className="row-actions">
                          {r.status === "Sent" ? <button className="btn-ghost btn-mini" onClick={() => startReply(q)}>{q.replied ? "Edit reply" : "Record reply"}</button> : null}
                          {decide && r.status === "Sent" && q.replied ? <button className="btn-mini" onClick={() => award(q)}>Award</button> : null}
                          {open && !q.replied ? <button className="btn-ghost btn-mini" onClick={() => removeVendor(q)}>Remove</button> : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {replyFor ? (
            <div style={{ marginTop: 12, padding: 12, border: "1px solid #cbd5e1", borderRadius: 8, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <strong>Reply from {r.quotes.find((q) => q.id === replyFor)?.vendor}</strong>
              <input aria-label="Unit price" type="number" min="0" step="0.01" placeholder="Unit price" style={{ width: 120 }} value={reply.unitPrice} onChange={(e) => setReply({ ...reply, unitPrice: e.target.value })} />
              <input aria-label="Delivery days" type="number" min="0" placeholder="Delivery (days)" style={{ width: 130 }} value={reply.deliveryDays} onChange={(e) => setReply({ ...reply, deliveryDays: e.target.value })} />
              <label style={labelStyle}>
                Valid until
                <input aria-label="Valid until" type="date" value={reply.validUntil} onChange={(e) => setReply({ ...reply, validUntil: e.target.value })} />
              </label>
              <input aria-label="Notes" placeholder="Notes (VAT, warranty…)" style={{ minWidth: 200 }} value={reply.notes} onChange={(e) => setReply({ ...reply, notes: e.target.value })} />
              <button onClick={saveReply}>Save reply</button>
              <button className="btn-ghost" onClick={() => setReplyFor(null)}>Cancel</button>
            </div>
          ) : null}

          {open ? (
            <div style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input aria-label="Vendor name" placeholder="Vendor name" value={vendorForm.vendor} onChange={(e) => setVendorForm({ ...vendorForm, vendor: e.target.value })} />
              <input aria-label="Vendor contact" placeholder="Contact (optional)" value={vendorForm.contact} onChange={(e) => setVendorForm({ ...vendorForm, contact: e.target.value })} />
              <button className="btn-ghost" onClick={addVendor}>+ Add vendor</button>
            </div>
          ) : null}
        </div>
      </>
    );
  }

  // ---- list view
  return (
    <>
      <h1>Request for Quotation</h1>
      <p className="page-sub">Ask several vendors for a price, compare their replies, then award one. The winner&apos;s vendor and price are copied to the purchase request.</p>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "4px 0 14px" }}>
        <span className="badge badge-gray">Draft: {counts.Draft}</span>
        <span className="badge badge-blue">Waiting for replies: {counts.Sent}</span>
        <span className="badge badge-green">Awarded: {counts.Awarded}</span>
        <span className="badge badge-red">Cancelled: {counts.Cancelled}</span>
      </div>

      {errorBox}
      {noticeBox}

      <div className="panel assets-toolbar">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? "btn-mini" : "btn-ghost btn-mini"} onClick={() => setTab(t)}>{t} ({counts[t]})</button>
        ))}
        <input aria-label="Search requests" placeholder="Search RFQ no., item, PR…" style={{ minWidth: 220 }} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn-ghost" onClick={loadList}>Refresh</button>
        <button onClick={() => openForm(null)}>+ New RFQ</button>
      </div>

      {formPanel}

      <div className="panel">
        {loading && rfqs.length === 0 ? (
          <div className="skeleton skeleton-line" />
        ) : visible.length === 0 ? (
          <div className="state-empty">{error ? "" : rfqs.length === 0 ? "No requests for quotation yet. Click “+ New RFQ”." : "No requests match your filter."}</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>{head("RFQ No.")}{head("Item")}{head("Qty", true)}{head("Purchase request")}{head("Reply by")}{head("Replies", true)}{head("Lowest total", true)}{head("Status")}</tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => setParams({ rfq: String(r.id) })}>
                    <td><strong>{r.rfqNo}</strong></td>
                    <td>{r.title}</td>
                    <td style={{ textAlign: "right" }}>{r.qty}</td>
                    <td>{r.prNo || "—"}</td>
                    <td>{r.replyBy || "—"}</td>
                    <td style={{ textAlign: "right" }}>{r.replies} of {r.vendors}</td>
                    <td style={{ textAlign: "right" }}>{money(r.lowestTotal)}</td>
                    <td><span className={`badge ${STATUS_BADGE[r.status] ?? "badge-gray"}`}>{r.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

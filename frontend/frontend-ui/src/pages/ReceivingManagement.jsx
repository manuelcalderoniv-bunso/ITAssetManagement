import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { apiGet, apiSend, unwrap, unwrapList } from "../api/client";
import { getUser } from "../hooks/useAuth";
import { canReceive } from "../utils/roles";
import SignaturePad, { fileToPng } from "../components/SignaturePad";

const STATUS_BADGE = { Pending: "badge-amber", "Under Review": "badge-blue", Returned: "badge-red", Received: "badge-green" };
const TABS = ["All", "Pending", "Under Review", "Returned", "Received"];
const SIGN_ROLES = ["Received by"];
const ITEM_TYPES = ["Laptop", "Desktop", "NUC/Mini PC", "Monitor", "Tablet", "Printer", "POS Printer", "Network Device", "UPS", "Accessory"];
const EMPTY_ITEM = { description: "", assetType: "", category: "", manufacturer: "", model: "", qty: "1", unitPrice: "", department: "", tracked: true };
const EMPTY_FORM = { supplier: "", company: "", dateReceived: "", receivedBy: "", prId: "", remarks: "" };

const labelStyle = { display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "#64748b" };

const head = (label, right) => (
  <th className="col-head">
    <span className="col-head-btn" style={{ cursor: "default", justifyContent: right ? "flex-end" : undefined }}>
      <span>{label}</span>
    </span>
  </th>
);

const money = (n) => `₱${Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2 })}`;
const todayStr = () => new Date().toLocaleDateString("en-CA");
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function friendly(message = "") {
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "Cannot reach the server. Start the backend (npm run dev) and refresh.";
  if (/\(401\)/.test(message)) return "Your session has expired. Sign out and sign in again.";
  if (/\(403\)/.test(message)) return "Your role cannot open Receiving Management.";
  if (/\(404\)|\(500\)/.test(message)) return "Receiving Management is not set up yet. Run receiving.sql in pgAdmin and restart the backend.";
  return message || "Something went wrong.";
}

// ---------------------------------------------------------------- printing
// Laid out like the paper form: title, supplier / company on the left, control no. / date on the right,
// a ruled table with blank lines, the total, and the signatures at the bottom.

const MIN_ROWS = 12;

const PRINT_CSS = `
  @page{size:landscape;margin:12mm}
  body{font-family:Arial,Helvetica,sans-serif;color:#000;margin:0}
  .form{border:1.5px solid #000}
  h1{font-size:20px;letter-spacing:3px;text-align:center;margin:0;padding:10px 0;border-bottom:1.5px solid #000}
  table{border-collapse:collapse;width:100%}
  td,th{border:1px solid #000;padding:5px 8px;font-size:12px;vertical-align:top;text-align:left}
  .head td{border-top:none;font-size:13px}.head td:first-child,.head td:last-child{border-left:none}.head td:last-child{border-right:none}
  .items th{text-align:center;font-size:12px;letter-spacing:1px}
  .items td:first-child,.items th:first-child{border-left:none}.items td:last-child,.items th:last-child{border-right:none}
  .items tr.blank td{height:22px}
  .c{text-align:center}.r{text-align:right}.total td{font-weight:700;border-bottom:none}
  small{color:#333;font-size:10.5px}
  .sig{display:flex;border-top:1px solid #000}
  .sig>div{flex:0 0 50%;width:50%;box-sizing:border-box;padding:8px 12px;min-height:84px;border-right:1px solid #000}
  .sig .lbl{font-size:12px;font-weight:700}
  .sig .box{height:48px;display:flex;align-items:flex-end;justify-content:center}.sig img{max-height:46px;max-width:100%}
  .sig .who{text-align:center;font-size:12px;border-top:1px solid #000;margin-top:2px;padding-top:3px;min-height:16px}
  .sig .when{text-align:center;font-size:10.5px;color:#333}
  .note{margin:8px 2px 0;font-size:11px;color:#333}
`;

const fmtDate = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? "");
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1].slice(2)}` : "";
};

function printReport(r) {
  const w = window.open("", "_blank", "width=1000,height=800");
  if (!w) return false;

  const itemRows = r.items
    .map((i) => {
      const brandModel = [i.manufacturer, i.model].filter(Boolean).join(" ");
      const showBrand = brandModel && !i.description.toLowerCase().includes(brandModel.toLowerCase());
      const serials = i.units
        .map((u) => [u.serialNumber, u.assetTag ? `(${u.assetTag})` : ""].filter(Boolean).join(" "))
        .filter(Boolean);
      return `<tr><td class="c">${esc(i.qty)}</td><td class="c">${i.qty > 1 ? "pcs" : "pc"}</td>
        <td>${esc(i.description)}${showBrand ? `<br>${esc(brandModel)}` : ""}${i.department ? `<br><small>For ${esc(i.department)}</small>` : ""}${
          serials.length ? `<br><small>S/N: ${serials.map(esc).join(", ")}</small>` : ""
        }</td><td class="r">${esc(money(i.unitPrice))}</td><td class="r">${esc(money(i.amount))}</td></tr>`;
    })
    .join("");
  const blanks = Array.from({ length: Math.max(0, MIN_ROWS - r.items.length) }, () => '<tr class="blank"><td>&nbsp;</td><td></td><td></td><td></td><td></td></tr>').join("");

  const sig = (role) => {
    const s = r.signatures.find((x) => x.role === role);
    return `<div><div class="lbl">${esc(role.toUpperCase())}:</div>
      <div class="box">${s ? `<img src="${esc(s.image)}" alt="">` : ""}</div>
      <div class="who">${s ? esc(s.name) : ""}</div><div class="when">${s ? esc(fmtDate(s.signedAt)) : ""}</div></div>`;
  };

  w.document.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.rrNo)}</title><style>${PRINT_CSS}</style></head><body>
      <div class="form">
        <h1>RECEIVING REPORT</h1>
        <table class="head">
          <tr><td style="width:62%"><strong>SUPPLIER:</strong> ${esc(r.supplier)}</td><td><strong>CONTROL NO.:</strong> ${esc(r.rrNo)}</td></tr>
          <tr><td><strong>COMPANY:</strong> ${esc(r.company)}</td><td><strong>DATE:</strong> ${esc(fmtDate(r.dateReceived))}</td></tr>
        </table>
        <table class="items">
          <thead><tr><th style="width:9%">QUANTITY</th><th style="width:8%">UNIT</th><th>DESCRIPTION</th><th style="width:14%">UNIT PRICE</th><th style="width:14%">AMOUNT</th></tr></thead>
          <tbody>${itemRows}${blanks}
            <tr class="total"><td colspan="4" class="r">TOTAL</td><td class="r">${esc(money(r.total))}</td></tr></tbody>
        </table>
        <div class="sig">${sig("Received by")}</div>
      </div>
      ${r.remarks || r.prNo ? `<p class="note">${r.prNo ? `Purchase request: ${esc(r.prNo)}. ` : ""}${r.remarks ? `Remarks: ${esc(r.remarks)}` : ""}</p>` : ""}
    </body></html>`
  );
  w.document.close();
  w.focus();
  w.print();
  return true;
}

// ---------------------------------------------------------------- page

export default function ReceivingManagement() {
  const role = getUser()?.role;
  const full = canReceive(role);
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get("rr")) || null;

  const [reports, setReports] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("All");
  const [search, setSearch] = useState("");

  const [detail, setDetail] = useState(null);
  const [units, setUnits] = useState({}); // unit id -> { serial, tag }

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [items, setItems] = useState([EMPTY_ITEM]);
  const [openPrs, setOpenPrs] = useState([]);

  const [saved, setSaved] = useState({ hasSignature: false, image: null });
  const [signRole, setSignRole] = useState(null);
  const [signMode, setSignMode] = useState("draw");
  const [signImage, setSignImage] = useState(null);
  const [saveIt, setSaveIt] = useState(false);
  const [busy, setBusy] = useState(""); // what the signature panel is doing right now
  const [signError, setSignError] = useState("");

  const fail = (err) => setError(friendly(err.message));

  const loadList = async () => {
    try {
      setLoading(true);
      setReports(unwrapList(await apiGet("/receiving/reports?status=all")));
      setError("");
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id) => {
    try {
      const r = unwrap(await apiGet(`/receiving/reports/${id}`));
      setDetail(r);
      const map = {};
      r.items.forEach((i) => i.units.forEach((u) => (map[u.id] = { serial: u.serialNumber ?? "", tag: u.assetTag ?? "" })));
      setUnits(map);
    } catch (err) {
      fail(err);
    }
  };

  const loadSaved = async () => {
    try {
      const d = unwrap(await apiGet("/receiving/signature"));
      setSaved({ hasSignature: Boolean(d.hasSignature), image: d.image ?? null });
    } catch {
      /* the saved signature is only a convenience */
    }
  };

  useEffect(() => {
    loadList();
    loadSaved();
  }, []);

  useEffect(() => {
    setDetail(null);
    setSignRole(null);
    if (openId) loadDetail(openId);
  }, [openId]);

  const counts = useMemo(() => {
    const c = { All: reports.length };
    TABS.slice(1).forEach((t) => (c[t] = reports.filter((r) => r.status === t).length));
    return c;
  }, [reports]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reports.filter((r) => {
      if (tab !== "All" && r.status !== tab) return false;
      if (!q) return true;
      return [r.rrNo, r.supplier, r.company, r.receivedBy, r.prNo].filter(Boolean).some((v) => String(v).toLowerCase().includes(q));
    });
  }, [reports, tab, search]);

  // ------------------------------------------------------------ form

  const openForm = async (r) => {
    if (r) {
      setEditingId(r.id);
      setForm({ supplier: r.supplier, company: r.company ?? "", dateReceived: r.dateReceived, receivedBy: r.receivedBy, prId: r.prId ? String(r.prId) : "", remarks: r.remarks ?? "" });
      setItems(r.items.map((i) => ({
        description: i.description, assetType: i.assetType, category: i.category ?? "", manufacturer: i.manufacturer ?? "", model: i.model ?? "",
        qty: String(i.qty), unitPrice: String(i.unitPrice), department: i.department ?? "", tracked: i.tracked,
      })));
    } else {
      const u = getUser();
      setEditingId(null);
      setForm({ ...EMPTY_FORM, receivedBy: u?.fullName ?? u?.full_name ?? u?.name ?? "" });
      setItems([EMPTY_ITEM]);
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

  const setItem = (n, patch) => setItems((list) => list.map((it, i) => (i === n ? { ...it, ...patch } : it)));

  const saveForm = async () => {
    if (!form.supplier.trim() || !form.receivedBy.trim()) {
      setError("Supplier and Received by are required.");
      return;
    }
    if (items.some((i) => !i.description.trim() || !i.assetType.trim())) {
      setError("Every item needs a description and a type.");
      return;
    }
    const body = {
      supplier: form.supplier.trim(), company: form.company, receivedBy: form.receivedBy.trim(), remarks: form.remarks,
      dateReceived: form.dateReceived, prId: form.prId === "" ? null : Number(form.prId),
      items: items.map((i) => ({
        description: i.description.trim(), assetType: i.assetType.trim(), category: i.category, manufacturer: i.manufacturer, model: i.model,
        qty: Number(i.qty), unitPrice: i.unitPrice, department: i.department, tracked: i.tracked,
      })),
    };
    try {
      let id = editingId;
      if (editingId) await apiSend(`/receiving/reports/${editingId}`, "PUT", body);
      else id = unwrap(await apiSend("/receiving/reports", "POST", body)).id;
      closeForm();
      setError("");
      await loadList();
      setParams({ rr: String(id) });
      if (id === openId) await loadDetail(id);
    } catch (err) {
      fail(err);
    }
  };

  // ------------------------------------------------------------ report actions

  const act = async (path, body, message) => {
    try {
      const res = await apiSend(path, "POST", body);
      setError("");
      setNotice(message ?? "");
      await Promise.all([loadList(), loadDetail(detail.id)]);
      return res;
    } catch (err) {
      fail(err);
      return null;
    }
  };

  const sendForReview = () => act(`/receiving/reports/${detail.id}/review`, {}, "Sent for review.");
  const reopen = () => act(`/receiving/reports/${detail.id}/reopen`, {}, "Report reopened.");
  const returnReport = () => {
    const reason = prompt(`Reason for returning ${detail.rrNo}?`);
    if (reason === null) return;
    if (!reason.trim()) return setError("A reason is required to return a report.");
    return act(`/receiving/reports/${detail.id}/return`, { reason: reason.trim() }, "Report returned.");
  };

  const receive = async () => {
    const pieces = detail.items.filter((i) => i.tracked).reduce((s, i) => s + i.qty, 0);
    const msg = `Receive ${detail.rrNo}? ${pieces} piece(s) will be added to the inventory${detail.prNo ? ` and ${detail.prNo} will be marked Delivered` : ""}. This cannot be undone.`;
    if (!confirm(msg)) return;
    const res = await act(`/receiving/reports/${detail.id}/receive`, {});
    if (res) {
      setNotice(`Received. Added to inventory: ${res.createdAssets.length ? res.createdAssets.join(", ") : "nothing (no tracked items)"}.${res.purchaseRequestDelivered ? ` ${detail.prNo} is now Delivered.` : ""}`);
    }
  };

  const saveUnits = async () => {
    const list = detail.items.flatMap((i) => i.units).map((u) => ({ id: u.id, serialNumber: units[u.id]?.serial ?? "", assetTag: units[u.id]?.tag ?? "" }));
    if (list.length === 0) return;
    try {
      await apiSend(`/receiving/reports/${detail.id}/units`, "PUT", { units: list });
      setError("");
      setNotice("Serial numbers saved.");
      await loadDetail(detail.id);
    } catch (err) {
      fail(err);
    }
  };

  // ------------------------------------------------------------ signing

  const startSign = (r) => {
    setSignRole(r);
    setSignMode(saved.hasSignature ? "saved" : "draw");
    setSignImage(null);
    setSaveIt(false);
    setSignError("");
    setBusy("");
  };

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSignError("");
    setSignImage(null);
    setBusy("Reading the picture…");
    try {
      setSignImage(await fileToPng(file));
    } catch (err) {
      setSignError(err.message);
    } finally {
      setBusy("");
    }
  };

  const SERVER_REFUSED = 'The server did not accept the signature. Check that the backend is running and that app.ts has express.json({ limit: "1mb" }).';

  const confirmSign = async () => {
    if (busy) return;
    const body = { role: signRole };
    if (signMode !== "saved") {
      if (!signImage) return setSignError("Draw or choose your signature first.");
      body.image = signImage;
      body.save = saveIt;
    }
    setSignError("");
    setBusy("Signing…");
    try {
      await apiSend(`/receiving/reports/${detail.id}/sign`, "POST", body);
      setError("");
      setNotice(`Signed as ${signRole}.`);
      setSignRole(null);
      await Promise.all([loadList(), loadDetail(detail.id)]);
      loadSaved();
    } catch (err) {
      setSignError(/\(413\)|failed to fetch|networkerror/i.test(err.message) ? SERVER_REFUSED : friendly(err.message));
    } finally {
      setBusy("");
    }
  };

  const removeSaved = async () => {
    if (!confirm("Remove your saved signature? Reports you already signed keep theirs.")) return;
    try {
      await apiSend("/receiving/signature", "DELETE");
      setSaved({ hasSignature: false, image: null });
      setSignMode("draw");
    } catch (err) {
      fail(err);
    }
  };

  const print = (r) => {
    if (!printReport(r)) setError("The print window was blocked. Allow pop-ups for this site and try again.");
  };

  // ------------------------------------------------------------ render

  const errorBox = error ? (
    <div className="state-error">
      <span>⚠️</span>
      <span>{error}</span>
    </div>
  ) : null;
  const noticeBox = notice ? (
    <div className="panel" style={{ marginBottom: 14, background: "#f0fdf4" }}>{notice}</div>
  ) : null;

  const formPanel = showForm ? (
    <div className="panel" style={{ marginBottom: 20 }}>
      <h3>{editingId ? "Edit receiving report" : "New receiving report"}</h3>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <input name="supplier" placeholder="Supplier" value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} />
        <input name="company" placeholder="Company" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
        <label style={labelStyle}>
          Date received
          <input type="date" max={todayStr()} value={form.dateReceived} onChange={(e) => setForm({ ...form, dateReceived: e.target.value })} />
        </label>
        <input name="receivedBy" placeholder="Received by" value={form.receivedBy} onChange={(e) => setForm({ ...form, receivedBy: e.target.value })} />
        <select aria-label="Purchase request" value={form.prId} onChange={(e) => setForm({ ...form, prId: e.target.value })}>
          <option value="">No purchase request</option>
          {openPrs.map((p) => (<option key={p.id} value={p.id}>{p.prNo} · {p.itemDescription}</option>))}
        </select>
        <input name="remarks" placeholder="Remarks" style={{ minWidth: 220 }} value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
      </div>

      {editingId ? (
        <p style={{ fontSize: 12.5, color: "#b45309", margin: "0 0 8px" }}>Saving replaces the items below, so serial numbers entered before will be cleared.</p>
      ) : null}

      {items.map((it, n) => (
        <div key={n} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8, paddingBottom: 8, borderBottom: "1px solid #e2e8f0" }}>
          <input aria-label={`Description ${n + 1}`} placeholder="Description" style={{ minWidth: 200 }} value={it.description} onChange={(e) => setItem(n, { description: e.target.value })} />
          <input aria-label={`Type ${n + 1}`} list="rr-types" placeholder="Type" style={{ width: 130 }} value={it.assetType} onChange={(e) => setItem(n, { assetType: e.target.value })} />
          <input aria-label={`Category ${n + 1}`} placeholder={it.assetType.trim().toLowerCase() === "accessory" ? "Category (Mouse, LAN Adapter…)" : "Category"} style={{ width: 150 }} value={it.category} onChange={(e) => setItem(n, { category: e.target.value })} />
          <input aria-label={`Brand ${n + 1}`} placeholder="Brand" style={{ width: 110 }} value={it.manufacturer} onChange={(e) => setItem(n, { manufacturer: e.target.value })} />
          <input aria-label={`Model ${n + 1}`} placeholder="Model" style={{ width: 110 }} value={it.model} onChange={(e) => setItem(n, { model: e.target.value })} />
          <input aria-label={`Qty ${n + 1}`} type="number" min="1" style={{ width: 70 }} value={it.qty} onChange={(e) => setItem(n, { qty: e.target.value })} />
          <input aria-label={`Unit price ${n + 1}`} type="number" min="0" step="0.01" placeholder="Unit price" style={{ width: 110 }} value={it.unitPrice} onChange={(e) => setItem(n, { unitPrice: e.target.value })} />
          <input aria-label={`Department ${n + 1}`} placeholder="For department (optional)" style={{ width: 170 }} value={it.department} onChange={(e) => setItem(n, { department: e.target.value })} />
          <label style={labelStyle}>
            <input type="checkbox" checked={it.tracked} onChange={(e) => setItem(n, { tracked: e.target.checked })} />
            Add to inventory
          </label>
          {items.length > 1 ? (
            <button type="button" className="btn-ghost btn-mini" onClick={() => setItems((l) => l.filter((_, i) => i !== n))}>Remove</button>
          ) : null}
        </div>
      ))}
      <datalist id="rr-types">
        {ITEM_TYPES.map((t) => (<option key={t} value={t} />))}
      </datalist>
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button type="button" className="btn-ghost" onClick={() => setItems([...items, EMPTY_ITEM])}>+ Add item</button>
        <button type="button" onClick={saveForm}>{editingId ? "Update Report" : "Save Report"}</button>
        <button type="button" className="btn-ghost" onClick={closeForm}>Cancel form</button>
      </div>
    </div>
  ) : null;

  // ---- detail view
  if (openId) {
    if (!detail) {
      return (<>{errorBox}<div className="panel"><div className="skeleton skeleton-line" /></div></>);
    }
    const r = detail;
    const locked = r.status === "Received";
    const trackedUnits = r.items.some((i) => i.units.length > 0);
    return (
      <>
        <button className="btn-ghost btn-mini" onClick={() => { setParams({}); setNotice(""); }}>← Back to list</button>
        <h1 style={{ marginTop: 10 }}>
          {r.rrNo} <span className={`badge ${STATUS_BADGE[r.status] ?? "badge-gray"}`}>{r.status}</span>
        </h1>
        <p className="page-sub">
          {r.supplier}{r.company ? ` · ${r.company}` : ""} · received {r.dateReceived} by {r.receivedBy}
          {r.prNo ? ` · for ${r.prNo}` : ""}
        </p>
        {r.status === "Returned" && r.returnReason ? <div className="state-error"><span>↩</span><span>Returned: {r.returnReason}</span></div> : null}
        {errorBox}
        {noticeBox}

        <div className="panel assets-toolbar">
          {!locked ? <button className="btn-ghost" onClick={() => openForm(r)}>Edit</button> : null}
          {r.status === "Pending" ? <button className="btn-ghost" onClick={sendForReview}>Send for review</button> : null}
          {r.status === "Returned" ? <button className="btn-ghost" onClick={reopen}>Reopen</button> : null}
          {full && (r.status === "Pending" || r.status === "Under Review") ? (
            <>
              <button className="btn-danger" onClick={returnReport}>Return</button>
              <button onClick={receive}>Receive into inventory</button>
            </>
          ) : null}
          <button className="btn-ghost" onClick={() => print(r)}>Print</button>
        </div>

        {formPanel}

        <div className="panel" style={{ marginBottom: 20 }}>
          <h3>Items</h3>
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>{head("Description")}{head("Type")}{head("Brand / Model")}{head("Qty", true)}{head("Unit price", true)}{head("Amount", true)}{head("For")}</tr>
              </thead>
              <tbody>
                {r.items.map((i) => (
                  <tr key={i.id}>
                    <td><strong>{i.description}</strong>{!i.tracked ? <div style={{ fontSize: 12, color: "#94a3b8" }}>Not added to inventory</div> : null}</td>
                    <td>{i.assetType}{i.category ? <div style={{ fontSize: 12, color: "#94a3b8" }}>{i.category}</div> : null}</td>
                    <td>{[i.manufacturer, i.model].filter(Boolean).join(" ") || "—"}</td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{i.qty}</td>
                    <td style={{ textAlign: "right" }}>{money(i.unitPrice)}</td>
                    <td style={{ textAlign: "right" }}>{money(i.amount)}</td>
                    <td>{i.department || "IT"}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={5} style={{ textAlign: "right", fontWeight: 700 }}>Total</td>
                  <td style={{ textAlign: "right", fontWeight: 700 }}>{money(r.total)}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {trackedUnits ? (
          <div className="panel" style={{ marginBottom: 20 }}>
            <h3>Serial numbers and asset tags</h3>
            <p style={{ fontSize: 12.5, color: "#64748b", margin: "0 0 10px" }}>
              One line per piece. Leave the asset tag blank to get the next number automatically. Accessories do not need a serial number.
            </p>
            {r.items.filter((i) => i.units.length > 0).map((i) => (
              <div key={i.id} style={{ marginBottom: 12 }}>
                <strong style={{ fontSize: 13 }}>{i.description}</strong>
                {i.units.map((u, n) => (
                  <div key={u.id} style={{ display: "flex", gap: 8, marginTop: 6, alignItems: "center" }}>
                    <span style={{ width: 28, color: "#94a3b8", fontSize: 12 }}>{n + 1}</span>
                    <input
                      aria-label={`Serial ${i.description} ${n + 1}`}
                      placeholder={i.serialRequired ? "Serial number (required)" : "Serial number (optional)"}
                      disabled={locked}
                      value={units[u.id]?.serial ?? ""}
                      onChange={(e) => setUnits({ ...units, [u.id]: { ...units[u.id], serial: e.target.value } })}
                    />
                    <input
                      aria-label={`Asset tag ${i.description} ${n + 1}`}
                      placeholder="Asset tag (automatic)"
                      disabled={locked}
                      value={units[u.id]?.tag ?? ""}
                      onChange={(e) => setUnits({ ...units, [u.id]: { ...units[u.id], tag: e.target.value } })}
                    />
                  </div>
                ))}
              </div>
            ))}
            {!locked ? <button className="btn-ghost" onClick={saveUnits}>Save serial numbers</button> : null}
          </div>
        ) : null}

        <div className="panel">
          <h3>Signatures</h3>
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
            {SIGN_ROLES.map((role) => {
              const s = r.signatures.find((x) => x.role === role);
              const canSign = !s || !locked;
              return (
                <div key={role} style={{ flex: "1 1 240px", maxWidth: 420, border: "1px solid #e2e8f0", borderRadius: 8, padding: 10 }}>
                  <div style={{ fontSize: 12, color: "#64748b" }}>{role}</div>
                  <div style={{ height: 70, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {s ? <img src={s.image} alt={`${role} signature`} style={{ maxHeight: 64, maxWidth: "100%" }} /> : <span style={{ color: "#cbd5e1" }}>Not signed</span>}
                  </div>
                  {s ? <div style={{ fontSize: 12.5 }}><strong>{s.name}</strong><div style={{ color: "#94a3b8" }}>{new Date(s.signedAt).toLocaleString("en-US")}</div></div> : null}
                  {canSign ? (
                    <button className="btn-ghost btn-mini" style={{ marginTop: 6 }} onClick={() => startSign(role)}>{s ? "Sign again" : "Sign"}</button>
                  ) : null}
                </div>
              );
            })}
          </div>

          {signRole ? (
            <div style={{ marginTop: 14, padding: 12, border: "1px solid #cbd5e1", borderRadius: 8 }}>
              <strong>Sign as {signRole}</strong>
              <div style={{ display: "flex", gap: 6, margin: "8px 0" }}>
                {saved.hasSignature ? <button className={signMode === "saved" ? "btn-mini" : "btn-ghost btn-mini"} onClick={() => setSignMode("saved")}>My saved signature</button> : null}
                <button className={signMode === "draw" ? "btn-mini" : "btn-ghost btn-mini"} onClick={() => { setSignMode("draw"); setSignImage(null); }}>Draw</button>
                <button className={signMode === "upload" ? "btn-mini" : "btn-ghost btn-mini"} onClick={() => { setSignMode("upload"); setSignImage(null); }}>Upload a picture</button>
              </div>
              {signMode === "saved" && saved.image ? (
                <div>
                  <img src={saved.image} alt="Your saved signature" style={{ maxHeight: 80, border: "1px solid #e2e8f0", borderRadius: 6, padding: 4 }} />
                  <div><button className="btn-ghost btn-mini" onClick={removeSaved}>Remove my saved signature</button></div>
                </div>
              ) : null}
              {signMode === "draw" ? <SignaturePad onChange={setSignImage} /> : null}
              {signMode === "upload" ? (
                <div>
                  <input type="file" accept="image/png,image/jpeg" aria-label="Signature picture" disabled={Boolean(busy)} onChange={onFile} />
                  <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                    Use a clear photo of your signature in dark ink on white paper. It is shrunk automatically.
                  </div>
                  {signImage ? <div><img src={signImage} alt="Signature preview" style={{ maxHeight: 80, marginTop: 8, border: "1px solid #e2e8f0", borderRadius: 6 }} /></div> : null}
                </div>
              ) : null}
              {signMode !== "saved" ? (
                <label style={{ ...labelStyle, marginTop: 8 }}>
                  <input type="checkbox" checked={saveIt} onChange={(e) => setSaveIt(e.target.checked)} />
                  Save as my signature for next time
                </label>
              ) : null}
              {busy ? <div role="status" style={{ marginTop: 10, color: "#2563eb" }}>⏳ {busy}</div> : null}
              {signError ? <div className="state-error" style={{ marginTop: 10 }}><span>⚠️</span><span>{signError}</span></div> : null}
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button onClick={confirmSign} disabled={Boolean(busy)}>{busy === "Signing…" ? "Signing…" : "Sign"}</button>
                <button className="btn-ghost" disabled={busy === "Signing…"} onClick={() => setSignRole(null)}>Cancel</button>
              </div>
            </div>
          ) : null}
        </div>
      </>
    );
  }

  // ---- list view
  return (
    <>
      <h1>Receiving Management</h1>
      <p className="page-sub">Record what arrives. Once a report is received, its items go into the inventory and the purchase request is marked Delivered.</p>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "4px 0 14px" }}>
        <span className="badge badge-amber">Pending validation: {counts.Pending}</span>
        <span className="badge badge-blue">Under review: {counts["Under Review"]}</span>
        <span className="badge badge-red">Returned: {counts.Returned}</span>
        <span className="badge badge-green">Received: {counts.Received}</span>
      </div>

      {errorBox}
      {noticeBox}

      <div className="panel assets-toolbar">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? "btn-mini" : "btn-ghost btn-mini"} onClick={() => setTab(t)}>{t} ({counts[t]})</button>
        ))}
        <input aria-label="Search reports" placeholder="Search RR no., supplier, company…" style={{ minWidth: 240 }} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="btn-ghost" onClick={loadList}>Refresh</button>
        <button onClick={() => openForm(null)}>+ New Receiving Report</button>
      </div>

      {formPanel}

      <div className="panel">
        {loading && reports.length === 0 ? (
          <div className="skeleton skeleton-line" />
        ) : visible.length === 0 ? (
          <div className="state-empty">{error ? "" : reports.length === 0 ? "No receiving reports yet. Click “+ New Receiving Report”." : "No reports match your filter."}</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>{head("RR No.")}{head("Date received")}{head("Supplier")}{head("Company")}{head("Purchase request")}{head("Items", true)}{head("Total", true)}{head("Status")}{head("Actions")}</tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => setParams({ rr: String(r.id) })}>
                    <td><strong>{r.rrNo}</strong></td>
                    <td>{r.dateReceived}</td>
                    <td>{r.supplier}</td>
                    <td>{r.company || "—"}</td>
                    <td>{r.prNo || "—"}</td>
                    <td style={{ textAlign: "right" }}>{r.pieces}</td>
                    <td style={{ textAlign: "right" }}>{money(r.total)}</td>
                    <td><span className={`badge ${STATUS_BADGE[r.status] ?? "badge-gray"}`}>{r.status}</span></td>
                    <td>
                      <div className="row-actions">
                        <button className="btn-ghost btn-mini" onClick={(e) => { e.stopPropagation(); setParams({ rr: String(r.id) }); }}>View</button>
                      </div>
                    </td>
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

import { Router, Request, Response } from "express";
import { db } from "../../infrastructure/database/db";
import { authMiddleware, requireRole } from "../middlewares/authMiddleware";
import { CreateAuditLog } from "../../application/services/CreateAuditLog";

/**
 * Request for Quotation.
 *   Draft -> Sent (needs at least one vendor) -> Awarded (one replied quote is chosen) | Cancelled (reason)
 * Awarding copies the vendor and the total price to the linked purchase request while it is still New.
 * Everything needs a login and an RFQ role. IT Support can prepare and record replies;
 * awarding and cancelling need RFQ_FULL_ROLES.
 */

const router = Router();
const audit = new CreateAuditLog();

export const RFQ_FULL_ROLES = ["Procurement", "IT Manager", "IT Administrator", "Super Admin"];
export const RFQ_ROLES = [...RFQ_FULL_ROLES, "IT Support"];
const STATUSES = ["Draft", "Sent", "Awarded", "Cancelled"];

router.use("/rfq", authMiddleware, requireRole(...RFQ_ROLES));
const fullAccess = requireRole(...RFQ_FULL_ROLES);

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const emailOf = (req: Request): string => (req as any).user.email;

function fail(res: Response, err: unknown, label: string): Response {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ success: false, message: err.message, error: err.message });
  }
  console.error(`${label} failed:`, err);
  return res.status(500).json({ success: false, message: `${label} failed`, error: `${label} failed` });
}

// ---------- validation helpers ----------

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function cleanDate(v: unknown, label: string): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  if (typeof v === "string") {
    const m = DATE_RE.exec(v);
    if (m) {
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const t = new Date(Date.UTC(y, mo - 1, d));
      if (t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d) return v;
    }
  }
  throw new ApiError(400, `${label} must be a valid date (YYYY-MM-DD).`);
}

function cleanText(v: unknown, label: string, max: number): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new ApiError(400, `${label} must be text.`);
  const t = v.trim();
  if (t === "") return null;
  if (t.length > max) throw new ApiError(400, `${label} is too long (max ${max}).`);
  return t;
}

function requiredText(v: unknown, label: string, max: number): string {
  const t = cleanText(v, label, max);
  if (!t) throw new ApiError(400, `${label} is required.`);
  return t;
}

function parseId(v: unknown, label = "id"): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(400, `Invalid ${label}.`);
  return n;
}

function cleanQty(v: unknown): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 100000) {
    throw new ApiError(400, "Quantity must be a whole number from 1 to 100000.");
  }
  return n;
}

function cleanPrice(v: unknown): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new ApiError(400, "Unit price must be a number, 0 or more.");
  return Math.round(n * 100) / 100;
}

function cleanDays(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 3650) throw new ApiError(400, "Delivery days must be a whole number, 0 or more.");
  return n;
}

const parsePrId = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : parseId(v, "purchase request"));

async function todayStr(trx: any = db): Promise<string> {
  const r = await trx.raw("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d");
  return r.rows[0].d as string;
}

async function checkPr(trx: any, prId: number | null): Promise<void> {
  if (prId === null) return;
  if (!(await trx("purchase_requests").where("id", prId).first())) throw new ApiError(400, "The linked purchase request does not exist.");
}

// ---------- data access ----------

async function getRfq(id: number, trx: any = db): Promise<any | null> {
  const h = await trx.raw(
    `SELECT r.*, to_char(r.reply_by, 'YYYY-MM-DD') AS reply_str, pr.pr_no
       FROM rfqs r LEFT JOIN purchase_requests pr ON pr.id = r.pr_id WHERE r.id = ?`, [id]);
  const r = h.rows[0];
  if (!r) return null;
  const qs = (await trx.raw(
    `SELECT *, to_char(valid_until, 'YYYY-MM-DD') AS valid_str, to_char(replied_at, 'YYYY-MM-DD') AS replied_str
       FROM rfq_quotes WHERE rfq_id = ? ORDER BY id`, [id])).rows;
  const replied = qs.filter((q: any) => q.unit_price !== null);
  const lowest = replied.length
    ? replied.reduce((a: any, b: any) => (Number(b.unit_price) < Number(a.unit_price) ? b : a))
    : null;
  return {
    id: r.id, rfqNo: r.rfq_no, prId: r.pr_id ?? null, prNo: r.pr_no ?? null, title: r.title, details: r.details ?? null,
    qty: r.qty, replyBy: r.reply_str ?? null, status: r.status, awardedQuoteId: r.awarded_quote_id ?? null,
    cancelReason: r.cancel_reason ?? null, lowestQuoteId: lowest ? lowest.id : null,
    quotes: qs.map((q: any) => ({
      id: q.id, vendor: q.vendor, contact: q.contact ?? null,
      unitPrice: q.unit_price === null ? null : Number(q.unit_price),
      total: q.unit_price === null ? null : Math.round(Number(q.unit_price) * r.qty * 100) / 100,
      deliveryDays: q.delivery_days ?? null, validUntil: q.valid_str ?? null, notes: q.notes ?? null,
      repliedAt: q.replied_str ?? null, replied: q.unit_price !== null,
    })),
  };
}

async function lockedRfq(trx: any, id: number, allowed: string[]): Promise<any> {
  const r = await trx("rfqs").where("id", id).forUpdate().first();
  if (!r) throw new ApiError(404, "Request for quotation not found.");
  if (!allowed.includes(r.status)) throw new ApiError(409, `A ${r.status} request for quotation cannot be changed this way.`);
  return r;
}

// ---------- routes ----------

/** GET /rfq/rfqs?status=all|Draft|Sent|Awarded|Cancelled */
router.get("/rfq/rfqs", async (req: Request, res: Response) => {
  try {
    const status = String(req.query.status ?? "all");
    const params: any[] = [];
    let where = "";
    if (status !== "all") {
      if (!STATUSES.includes(status)) throw new ApiError(400, `Status must be all or one of: ${STATUSES.join(", ")}.`);
      where = " WHERE r.status = ?";
      params.push(status);
    }
    const rows = (await db.raw(
      `SELECT r.id, r.rfq_no, r.title, r.qty, r.status, to_char(r.reply_by, 'YYYY-MM-DD') AS reply_str, pr.pr_no,
              count(q.id)::int AS vendors, count(q.unit_price)::int AS replies, min(q.unit_price) AS lowest
         FROM rfqs r
         LEFT JOIN purchase_requests pr ON pr.id = r.pr_id
         LEFT JOIN rfq_quotes q ON q.rfq_id = r.id
        ${where} GROUP BY r.id, pr.pr_no ORDER BY r.id DESC LIMIT 2000`, params)).rows;
    return res.status(200).json(rows.map((x: any) => ({
      id: x.id, rfqNo: x.rfq_no, title: x.title, qty: x.qty, status: x.status, replyBy: x.reply_str ?? null, prNo: x.pr_no ?? null,
      vendors: x.vendors, replies: x.replies,
      lowestTotal: x.lowest === null ? null : Math.round(Number(x.lowest) * x.qty * 100) / 100,
    })));
  } catch (err) {
    return fail(res, err, "Load requests for quotation");
  }
});

/** GET /rfq/rfqs/:id */
router.get("/rfq/rfqs/:id", async (req: Request, res: Response) => {
  try {
    const rfq = await getRfq(parseId(req.params.id));
    if (!rfq) throw new ApiError(404, "Request for quotation not found.");
    return res.status(200).json({ success: true, data: rfq });
  } catch (err) {
    return fail(res, err, "Load request for quotation");
  }
});

/** POST /rfq/rfqs */
router.post("/rfq/rfqs", async (req: Request, res: Response) => {
  try {
    const email = emailOf(req);
    const b = req.body ?? {};
    const title = requiredText(b.title, "Item", 255);
    const details = cleanText(b.details, "Details", 2000);
    const qty = cleanQty(b.qty ?? 1);
    const replyBy = cleanDate(b.replyBy, "Reply-by date");
    const prId = parsePrId(b.prId);

    const id: number = await db.transaction(async (trx) => {
      if (replyBy && replyBy < (await todayStr(trx))) throw new ApiError(400, "The reply-by date cannot be in the past.");
      await checkPr(trx, prId);
      const ins: any[] = await trx("rfqs").insert({
        pr_id: prId, title, details, qty, reply_by: replyBy ?? null, created_by: email, updated_by: email,
      }).returning("id");
      const newId: number = typeof ins[0] === "object" ? ins[0].id : ins[0];
      await trx.raw(`UPDATE rfqs SET rfq_no = 'RFQ-' || to_char(created_at, 'YYYY') || '-' || lpad(id::text, 5, '0') WHERE id = ?`, [newId]);
      return newId;
    });

    const created = await getRfq(id);
    await audit.execute(email, "Create", "rfqs", String(id), null, { rfqNo: created.rfqNo, title, qty }, req.ip || "");
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return fail(res, err, "Create request for quotation");
  }
});

/** PUT /rfq/rfqs/:id  (Draft or Sent) */
router.put("/rfq/rfqs/:id", async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const email = emailOf(req);
    const b = req.body ?? {};
    await db.transaction(async (trx) => {
      await lockedRfq(trx, id, ["Draft", "Sent"]);
      const changes: Record<string, unknown> = {};
      if (b.title !== undefined) changes.title = requiredText(b.title, "Item", 255);
      if (b.details !== undefined) changes.details = cleanText(b.details, "Details", 2000);
      if (b.qty !== undefined) changes.qty = cleanQty(b.qty);
      if (b.replyBy !== undefined) changes.reply_by = cleanDate(b.replyBy, "Reply-by date");
      if (b.prId !== undefined) {
        const prId = parsePrId(b.prId);
        await checkPr(trx, prId);
        changes.pr_id = prId;
      }
      if (Object.keys(changes).length === 0) throw new ApiError(400, "Nothing to update.");
      changes.updated_by = email;
      changes.updated_at = trx.fn.now();
      await trx("rfqs").where("id", id).update(changes);
    });
    await audit.execute(email, "Edit", "rfqs", String(id), null, { edited: true }, req.ip || "");
    return res.status(200).json({ success: true, data: await getRfq(id) });
  } catch (err) {
    return fail(res, err, "Update request for quotation");
  }
});

/** POST /rfq/rfqs/:id/vendors  { vendor, contact } */
router.post("/rfq/rfqs/:id/vendors", async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const email = emailOf(req);
    const vendor = requiredText(req.body?.vendor, "Vendor", 160);
    const contact = cleanText(req.body?.contact, "Contact", 160);
    await db.transaction(async (trx) => {
      await lockedRfq(trx, id, ["Draft", "Sent"]);
      const dup = await trx("rfq_quotes").where({ rfq_id: id }).whereRaw("lower(vendor) = lower(?)", [vendor]).first();
      if (dup) throw new ApiError(409, `${vendor} is already on this request.`);
      await trx("rfq_quotes").insert({ rfq_id: id, vendor, contact, created_by: email });
    });
    await audit.execute(email, "Edit", "rfqs", String(id), null, { vendorAdded: vendor }, req.ip || "");
    return res.status(201).json({ success: true, data: await getRfq(id) });
  } catch (err) {
    return fail(res, err, "Add vendor");
  }
});

/** DELETE /rfq/rfqs/:id/vendors/:quoteId  (only while the vendor has not replied) */
router.delete("/rfq/rfqs/:id/vendors/:quoteId", async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const quoteId = parseId(req.params.quoteId, "vendor");
    const email = emailOf(req);
    let vendor = "";
    await db.transaction(async (trx) => {
      await lockedRfq(trx, id, ["Draft", "Sent"]);
      const q = await trx("rfq_quotes").where({ id: quoteId, rfq_id: id }).first();
      if (!q) throw new ApiError(404, "Vendor not found on this request.");
      if (q.unit_price !== null) throw new ApiError(409, "This vendor has already replied and cannot be removed.");
      vendor = q.vendor;
      await trx("rfq_quotes").where("id", quoteId).delete();
    });
    await audit.execute(email, "Edit", "rfqs", String(id), { vendor }, { vendorRemoved: vendor }, req.ip || "");
    return res.status(200).json({ success: true, data: await getRfq(id) });
  } catch (err) {
    return fail(res, err, "Remove vendor");
  }
});

/** POST /rfq/rfqs/:id/send  (Draft -> Sent) */
router.post("/rfq/rfqs/:id/send", async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const email = emailOf(req);
    await db.transaction(async (trx) => {
      await lockedRfq(trx, id, ["Draft"]);
      const n = await trx("rfq_quotes").where("rfq_id", id).count({ c: "*" }).first();
      if (Number(n?.c) === 0) throw new ApiError(400, "Add at least one vendor before sending.");
      await trx("rfqs").where("id", id).update({ status: "Sent", updated_by: email, updated_at: trx.fn.now() });
    });
    await audit.execute(email, "Edit", "rfqs", String(id), { status: "Draft" }, { status: "Sent" }, req.ip || "");
    return res.status(200).json({ success: true, data: await getRfq(id) });
  } catch (err) {
    return fail(res, err, "Send request for quotation");
  }
});

/** PUT /rfq/rfqs/:id/quotes/:quoteId  { unitPrice, deliveryDays, validUntil, notes }  (a vendor's reply) */
router.put("/rfq/rfqs/:id/quotes/:quoteId", async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const quoteId = parseId(req.params.quoteId, "vendor");
    const email = emailOf(req);
    const b = req.body ?? {};
    const unitPrice = cleanPrice(b.unitPrice);
    const deliveryDays = cleanDays(b.deliveryDays);
    const validUntil = cleanDate(b.validUntil, "Valid-until date") ?? null;
    const notes = cleanText(b.notes, "Notes", 1000);

    await db.transaction(async (trx) => {
      const r = await trx("rfqs").where("id", id).forUpdate().first();
      if (!r) throw new ApiError(404, "Request for quotation not found.");
      if (r.status !== "Sent") throw new ApiError(409, r.status === "Draft" ? "Send the request to the vendors first." : `A ${r.status} request can no longer take replies.`);
      const q = await trx("rfq_quotes").where({ id: quoteId, rfq_id: id }).first();
      if (!q) throw new ApiError(404, "Vendor not found on this request.");
      await trx("rfq_quotes").where("id", quoteId).update({
        unit_price: unitPrice, delivery_days: deliveryDays, valid_until: validUntil, notes, replied_at: trx.raw("CURRENT_DATE"),
      });
    });
    await audit.execute(email, "Edit", "rfqs", String(id), null, { reply: quoteId, unitPrice }, req.ip || "");
    return res.status(200).json({ success: true, data: await getRfq(id) });
  } catch (err) {
    return fail(res, err, "Record reply");
  }
});

/** POST /rfq/rfqs/:id/award  { quoteId } */
router.post("/rfq/rfqs/:id/award", fullAccess, async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const quoteId = parseId(req.body?.quoteId, "quote");
    const email = emailOf(req);
    let prUpdated = false;
    let vendor = "";

    await db.transaction(async (trx) => {
      const r = await lockedRfq(trx, id, ["Sent"]);
      const q = await trx("rfq_quotes").where({ id: quoteId, rfq_id: id }).first();
      if (!q) throw new ApiError(404, "Quote not found on this request.");
      if (q.unit_price === null) throw new ApiError(409, "This vendor has not replied yet.");
      vendor = q.vendor;
      await trx("rfqs").where("id", id).update({ status: "Awarded", awarded_quote_id: quoteId, updated_by: email, updated_at: trx.fn.now() });
      if (r.pr_id) {
        const total = Math.round(Number(q.unit_price) * r.qty * 100) / 100;
        const upd = await trx.raw(
          `UPDATE purchase_requests SET vendor = ?, est_cost = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND status = 'New'`,
          [q.vendor, total, email, r.pr_id]);
        prUpdated = upd.rowCount > 0;
      }
    });

    await audit.execute(email, "Edit", "rfqs", String(id), { status: "Sent" }, { status: "Awarded", vendor, purchaseRequestUpdated: prUpdated }, req.ip || "");
    return res.status(200).json({ success: true, data: await getRfq(id), purchaseRequestUpdated: prUpdated });
  } catch (err) {
    return fail(res, err, "Award quotation");
  }
});

/** POST /rfq/rfqs/:id/cancel  { reason } */
router.post("/rfq/rfqs/:id/cancel", fullAccess, async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    const email = emailOf(req);
    const reason = requiredText(req.body?.reason, "A reason for cancelling", 500);
    let before = "";
    await db.transaction(async (trx) => {
      const r = await lockedRfq(trx, id, ["Draft", "Sent"]);
      before = r.status;
      await trx("rfqs").where("id", id).update({ status: "Cancelled", cancel_reason: reason, updated_by: email, updated_at: trx.fn.now() });
    });
    await audit.execute(email, "Edit", "rfqs", String(id), { status: before }, { status: "Cancelled", reason }, req.ip || "");
    return res.status(200).json({ success: true, data: await getRfq(id) });
  } catch (err) {
    return fail(res, err, "Cancel request for quotation");
  }
});

export default router;

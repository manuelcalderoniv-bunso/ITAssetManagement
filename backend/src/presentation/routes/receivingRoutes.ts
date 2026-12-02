import { Router, Request, Response } from "express";
import { db } from "../../infrastructure/database/db";
import { authMiddleware, requireRole } from "../middlewares/authMiddleware";
import { CreateAuditLog } from "../../application/services/CreateAuditLog";
import { Asset } from "../../domain/entities/Asset";

/**
 * Receiving Management.
 *   Pending -> Under Review -> Received   (Received creates the assets and marks the linked PR Delivered)
 *   Pending / Under Review -> Returned -> Pending (reopen)
 * Everything needs a login and an RR role. IT Support can create, edit, sign (Received by) and send for review;
 * returning and receiving (which writes to the asset inventory) need RR_FULL_ROLES.
 */

const router = Router();
const audit = new CreateAuditLog();

export const RR_FULL_ROLES = ["IT Manager", "IT Administrator", "Super Admin"];
export const RR_ROLES = ["IT Support", ...RR_FULL_ROLES];
const SIGN_ROLES = ["Received by"];
const STATUSES = ["Pending", "Under Review", "Returned", "Received"];
const MAX_SIGNATURE_BYTES = 200 * 1024;

router.use("/receiving", authMiddleware, requireRole(...RR_ROLES));
const fullAccess = requireRole(...RR_FULL_ROLES);

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const userOf = (req: Request): { userId: number; email: string; role: string } => (req as any).user;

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

function parseId(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(400, "Invalid id.");
  return n;
}

function cleanQty(v: unknown): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 1000) {
    throw new ApiError(400, "Quantity must be a whole number from 1 to 1000.");
  }
  return n;
}

function cleanPrice(v: unknown): number {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new ApiError(400, "Unit price must be a number, 0 or more.");
  return Math.round(n * 100) / 100;
}

async function todayStr(trx: any = db): Promise<string> {
  const r = await trx.raw("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d");
  return r.rows[0].d as string;
}

/** A signature must be a small PNG sent as a data URL. SVG and other types are refused. */
function cleanSignature(v: unknown): string {
  if (typeof v !== "string" || !v.startsWith("data:image/png;base64,")) {
    throw new ApiError(400, "The signature must be a PNG image.");
  }
  const bytes = Buffer.from(v.slice("data:image/png;base64,".length), "base64");
  if (bytes.length === 0 || bytes.length > MAX_SIGNATURE_BYTES) {
    throw new ApiError(400, "The signature image is empty or larger than 200 KB.");
  }
  if (bytes.subarray(0, 4).toString("hex") !== "89504e47") throw new ApiError(400, "The signature must be a PNG image.");
  return v;
}

const isAccessory = (assetType: string): boolean => assetType.trim().toLowerCase() === "accessory";

interface ItemInput {
  description: string; assetType: string; category: string | null; manufacturer: string | null;
  model: string | null; qty: number; unitPrice: number; tracked: boolean;
  department: string | null; serialRequired: boolean;
}

function cleanItems(v: unknown): ItemInput[] {
  if (!Array.isArray(v) || v.length === 0) throw new ApiError(400, "Add at least one item.");
  if (v.length > 50) throw new ApiError(400, "A receiving report can have at most 50 item lines.");
  return v.map((raw, i) => {
    const n = `Item ${i + 1}`;
    const b = raw ?? {};
    const assetType = requiredText(b.assetType, `${n}: type`, 60);
    return {
      description: requiredText(b.description, `${n}: description`, 255),
      assetType,
      category: cleanText(b.category, `${n}: category`, 60),
      manufacturer: cleanText(b.manufacturer, `${n}: brand`, 120),
      model: cleanText(b.model, `${n}: model`, 120),
      qty: cleanQty(b.qty ?? 1),
      unitPrice: cleanPrice(b.unitPrice),
      tracked: b.tracked === undefined ? true : b.tracked === true,
      // The department that ordered it, if it is not IT's own stock.
      department: cleanText(b.department, `${n}: department`, 120),
      // Accessories (mouse, LAN adapter...) often have no serial number.
      serialRequired: b.serialRequired === undefined ? !isAccessory(assetType) : b.serialRequired === true,
    };
  });
}

// ---------- data access ----------

async function getReport(id: number, trx: any = db): Promise<any | null> {
  const h = await trx.raw(
    `SELECT r.*, to_char(r.date_received, 'YYYY-MM-DD') AS date_str, pr.pr_no
       FROM receiving_reports r LEFT JOIN purchase_requests pr ON pr.id = r.pr_id
      WHERE r.id = ?`, [id]);
  const r = h.rows[0];
  if (!r) return null;
  const items = (await trx.raw("SELECT * FROM receiving_items WHERE rr_id = ? ORDER BY id", [id])).rows;
  const units = (await trx.raw(
    `SELECT u.* FROM receiving_units u JOIN receiving_items i ON i.id = u.item_id WHERE i.rr_id = ? ORDER BY u.id`, [id])).rows;
  const sigs = (await trx.raw("SELECT * FROM receiving_signatures WHERE rr_id = ? ORDER BY id", [id])).rows;
  return {
    id: r.id, rrNo: r.rr_no, supplier: r.supplier, company: r.company ?? null, prId: r.pr_id ?? null, prNo: r.pr_no ?? null,
    dateReceived: r.date_str, receivedBy: r.received_by, status: r.status, remarks: r.remarks ?? null,
    returnReason: r.return_reason ?? null, createdBy: r.created_by ?? null,
    items: items.map((i: any) => ({
      id: i.id, description: i.description, assetType: i.asset_type, category: i.category ?? null,
      manufacturer: i.manufacturer ?? null, model: i.model ?? null, qty: i.qty, unitPrice: Number(i.unit_price),
      amount: Math.round(i.qty * Number(i.unit_price) * 100) / 100, tracked: i.tracked,
      department: i.department ?? null, serialRequired: i.serial_required,
      units: units.filter((u: any) => u.item_id === i.id).map((u: any) => ({
        id: u.id, serialNumber: u.serial_number ?? null, assetTag: u.asset_tag ?? null, assetId: u.asset_id ?? null,
      })),
    })),
    total: items.reduce((s: number, i: any) => s + i.qty * Number(i.unit_price), 0),
    signatures: sigs.map((s: any) => ({
      role: s.signer_role, name: s.signer_name, email: s.signer_email, image: s.image, signedAt: s.signed_at,
    })),
  };
}

async function insertItems(trx: any, rrId: number, items: ItemInput[]): Promise<void> {
  for (const it of items) {
    const ins: any[] = await trx("receiving_items").insert({
      rr_id: rrId, description: it.description, asset_type: it.assetType, category: it.category,
      manufacturer: it.manufacturer, model: it.model, qty: it.qty, unit_price: it.unitPrice, tracked: it.tracked,
      department: it.department, serial_required: it.serialRequired,
    }).returning("id");
    const itemId = typeof ins[0] === "object" ? ins[0].id : ins[0];
    if (it.tracked) {
      await trx("receiving_units").insert(Array.from({ length: it.qty }, () => ({ item_id: itemId })));
    }
  }
}

async function lockedOpenReport(trx: any, id: number): Promise<any> {
  const r = await trx("receiving_reports").where("id", id).forUpdate().first();
  if (!r) throw new ApiError(404, "Receiving report not found.");
  if (r.status === "Received") throw new ApiError(409, "This report is already Received and can no longer be changed.");
  return r;
}

async function checkPr(trx: any, prId: number | null): Promise<void> {
  if (prId === null) return;
  const pr = await trx("purchase_requests").where("id", prId).first();
  if (!pr) throw new ApiError(400, "The linked purchase request does not exist.");
}

const parsePrId = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ApiError(400, "Invalid purchase request.");
  return n;
};

// ---------- reports ----------

/** GET /receiving/reports?status=all|Pending|Under Review|Returned|Received */
router.get("/receiving/reports", async (req: Request, res: Response) => {
  try {
    const status = String(req.query.status ?? "all");
    const params: any[] = [];
    let where = "";
    if (status !== "all") {
      if (!STATUSES.includes(status)) throw new ApiError(400, `Status must be all or one of: ${STATUSES.join(", ")}.`);
      where = " WHERE r.status = ?";
      params.push(status);
    }
    const r = await db.raw(
      `SELECT r.id, r.rr_no, r.supplier, r.company, r.received_by, r.status, r.updated_at,
              to_char(r.date_received, 'YYYY-MM-DD') AS date_str, pr.pr_no,
              COALESCE(i.lines, 0) AS lines, COALESCE(i.pieces, 0) AS pieces, COALESCE(i.total, 0) AS total
         FROM receiving_reports r
         LEFT JOIN purchase_requests pr ON pr.id = r.pr_id
         LEFT JOIN (SELECT rr_id, count(*)::int AS lines, sum(qty)::int AS pieces, sum(qty * unit_price) AS total
                      FROM receiving_items GROUP BY rr_id) i ON i.rr_id = r.id
        ${where} ORDER BY r.date_received DESC, r.id DESC LIMIT 2000`, params);
    return res.status(200).json(r.rows.map((x: any) => ({
      id: x.id, rrNo: x.rr_no, supplier: x.supplier, company: x.company ?? null, receivedBy: x.received_by,
      status: x.status, dateReceived: x.date_str, prNo: x.pr_no ?? null, lines: x.lines, pieces: x.pieces,
      total: Number(x.total), updatedAt: x.updated_at,
    })));
  } catch (err) {
    return fail(res, err, "Load receiving reports");
  }
});

/** GET /receiving/reports/:id */
router.get("/receiving/reports/:id", async (req: Request, res: Response) => {
  try {
    const report = await getReport(parseId(String(req.params.id)));
    if (!report) throw new ApiError(404, "Receiving report not found.");
    return res.status(200).json({ success: true, data: report });
  } catch (err) {
    return fail(res, err, "Load receiving report");
  }
});

/** POST /receiving/reports */
router.post("/receiving/reports", async (req: Request, res: Response) => {
  try {
    const email = userOf(req).email;
    const b = req.body ?? {};
    const supplier = requiredText(b.supplier, "Supplier", 160);
    const company = cleanText(b.company, "Company", 160);
    const receivedBy = requiredText(b.receivedBy, "Received by", 160);
    const remarks = cleanText(b.remarks, "Remarks", 2000);
    const dateReceived = cleanDate(b.dateReceived, "Date received");
    const prId = parsePrId(b.prId);
    const items = cleanItems(b.items);

    const id: number = await db.transaction(async (trx) => {
      if (dateReceived && dateReceived > (await todayStr(trx))) throw new ApiError(400, "The date received cannot be in the future.");
      await checkPr(trx, prId);
      const row: Record<string, unknown> = {
        supplier, company, pr_id: prId, received_by: receivedBy, remarks, created_by: email, updated_by: email,
      };
      if (dateReceived) row.date_received = dateReceived;
      const ins: any[] = await trx("receiving_reports").insert(row).returning("id");
      const newId: number = typeof ins[0] === "object" ? ins[0].id : ins[0];
      await trx.raw(
        `UPDATE receiving_reports
            SET rr_no = 'RR-' || to_char(date_received, 'YYYY') || '-' || lpad(id::text, 5, '0') WHERE id = ?`, [newId]);
      await insertItems(trx, newId, items);
      return newId;
    });

    const created = await getReport(id);
    await audit.execute(email, "Create", "receiving_reports", String(id), null,
      { rrNo: created.rrNo, supplier, lines: items.length }, req.ip || "");
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return fail(res, err, "Create receiving report");
  }
});

/** PUT /receiving/reports/:id  (header; sending `items` replaces every item and its serials) */
router.put("/receiving/reports/:id", async (req: Request, res: Response) => {
  try {
    const id = parseId(String(req.params.id));
    const email = userOf(req).email;
    const b = req.body ?? {};

    await db.transaction(async (trx) => {
      await lockedOpenReport(trx, id);
      const changes: Record<string, unknown> = {};
      if (b.supplier !== undefined) changes.supplier = requiredText(b.supplier, "Supplier", 160);
      if (b.company !== undefined) changes.company = cleanText(b.company, "Company", 160);
      if (b.receivedBy !== undefined) changes.received_by = requiredText(b.receivedBy, "Received by", 160);
      if (b.remarks !== undefined) changes.remarks = cleanText(b.remarks, "Remarks", 2000);
      if (b.dateReceived !== undefined) {
        const d = cleanDate(b.dateReceived, "Date received");
        if (!d) throw new ApiError(400, "Date received is required.");
        if (d > (await todayStr(trx))) throw new ApiError(400, "The date received cannot be in the future.");
        changes.date_received = d;
      }
      if (b.prId !== undefined) {
        const prId = parsePrId(b.prId);
        await checkPr(trx, prId);
        changes.pr_id = prId;
      }
      const items = b.items !== undefined ? cleanItems(b.items) : null;
      if (Object.keys(changes).length === 0 && !items) throw new ApiError(400, "Nothing to update.");

      changes.updated_by = email;
      changes.updated_at = trx.fn.now();
      await trx("receiving_reports").where("id", id).update(changes);
      if (items) {
        await trx("receiving_items").where("rr_id", id).delete();
        await insertItems(trx, id, items);
      }
    });

    await audit.execute(email, "Edit", "receiving_reports", String(id), null, { edited: true }, req.ip || "");
    return res.status(200).json({ success: true, data: await getReport(id) });
  } catch (err) {
    return fail(res, err, "Update receiving report");
  }
});

/** PUT /receiving/reports/:id/units  { units: [{ id, serialNumber, assetTag }] } */
router.put("/receiving/reports/:id/units", async (req: Request, res: Response) => {
  try {
    const id = parseId(String(req.params.id));
    const email = userOf(req).email;
    const list = req.body?.units;
    if (!Array.isArray(list) || list.length === 0) throw new ApiError(400, "Send the units to update.");

    const clean = list.map((u: any) => ({
      id: parseId(String(u?.id)),
      serial: cleanText(u?.serialNumber, "Serial number", 120),
      tag: cleanText(u?.assetTag, "Asset tag", 50)?.toUpperCase() ?? null,
    }));
    const serials = clean.map((u) => u.serial?.toLowerCase()).filter(Boolean);
    if (new Set(serials).size !== serials.length) throw new ApiError(400, "The same serial number is entered twice.");
    const tags = clean.map((u) => u.tag).filter(Boolean);
    if (new Set(tags).size !== tags.length) throw new ApiError(400, "The same asset tag is entered twice.");

    await db.transaction(async (trx) => {
      await lockedOpenReport(trx, id);
      const own = (await trx.raw(
        `SELECT u.id FROM receiving_units u JOIN receiving_items i ON i.id = u.item_id WHERE i.rr_id = ?`, [id])).rows
        .map((r: any) => r.id);
      for (const u of clean) {
        if (!own.includes(u.id)) throw new ApiError(400, "A unit does not belong to this report.");
        await trx("receiving_units").where("id", u.id).update({ serial_number: u.serial, asset_tag: u.tag });
      }
    });

    await audit.execute(email, "Edit", "receiving_reports", String(id), null, { units: clean.length }, req.ip || "");
    return res.status(200).json({ success: true, data: await getReport(id) });
  } catch (err) {
    return fail(res, err, "Update units");
  }
});

async function transition(req: Request, res: Response, from: string[], to: string, label: string, reason?: string) {
  try {
    const id = parseId(String(req.params.id));
    const email = userOf(req).email;
    let before = "";
    await db.transaction(async (trx) => {
      const r = await trx("receiving_reports").where("id", id).forUpdate().first();
      if (!r) throw new ApiError(404, "Receiving report not found.");
      if (!from.includes(r.status)) throw new ApiError(409, `A ${r.status} report cannot be changed this way.`);
      before = r.status;
      await trx("receiving_reports").where("id", id).update({
        status: to, return_reason: to === "Returned" ? reason : null, updated_by: email, updated_at: trx.fn.now(),
      });
    });
    await audit.execute(email, "Edit", "receiving_reports", String(id), { status: before },
      { status: to, ...(reason ? { reason } : {}) }, req.ip || "");
    return res.status(200).json({ success: true, data: await getReport(id) });
  } catch (err) {
    return fail(res, err, label);
  }
}

router.post("/receiving/reports/:id/review", (req, res) =>
  transition(req, res, ["Pending"], "Under Review", "Send for review"));

router.post("/receiving/reports/:id/reopen", (req, res) =>
  transition(req, res, ["Returned"], "Pending", "Reopen report"));

router.post("/receiving/reports/:id/return", fullAccess, (req, res) => {
  try {
    const reason = requiredText(req.body?.reason, "A reason for returning", 500);
    return transition(req, res, ["Pending", "Under Review"], "Returned", "Return report", reason);
  } catch (err) {
    return fail(res, err, "Return report");
  }
});

// ---------- receive: the report becomes assets ----------

const prefixOf = (assetType: string, category: string | null): string => {
  const source = isAccessory(assetType) && category ? category : assetType;
  const p = source.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 3);
  return p.length >= 2 ? p : "AST";
};

// Stored when an accessory has no serial number: keeps the inventory row valid and unique.
const noSerial = (tag: string): string => `N/A-${tag}`;

/** POST /receiving/reports/:id/receive */
router.post("/receiving/reports/:id/receive", fullAccess, async (req: Request, res: Response) => {
  try {
    const id = parseId(String(req.params.id));
    const email = userOf(req).email;
    let created: string[] = [];
    let before = "";
    let prDelivered = false;

    await db.transaction(async (trx) => {
      await trx.raw("SELECT pg_advisory_xact_lock(hashtext('asset_tag'))");
      const rr = await lockedOpenReport(trx, id);
      if (rr.status === "Returned") throw new ApiError(409, "A returned report must be reopened first.");
      before = rr.status;

      const rows = (await trx.raw(
        `SELECT i.id AS item_id, i.description, i.asset_type, i.category, i.manufacturer, i.model, i.unit_price,
                i.department, i.serial_required, u.id AS unit_id, u.serial_number, u.asset_tag
           FROM receiving_items i JOIN receiving_units u ON u.item_id = i.id
          WHERE i.rr_id = ? AND i.tracked ORDER BY i.id, u.id`, [id])).rows;

      for (const r of rows) {
        if (!r.manufacturer || !r.model) throw new ApiError(400, `${r.description}: brand and model are required before receiving.`);
        if (r.serial_required && !r.serial_number) {
          throw new ApiError(400, `${r.description}: every piece needs a serial number before receiving.`);
        }
      }

      const serials = rows.map((r: any) => r.serial_number).filter(Boolean);
      const dupSerial = serials.length
        ? await trx("assets").whereIn("serial_number", serials).select("serial_number", "asset_tag")
        : [];
      if (dupSerial.length) {
        throw new ApiError(409, `Serial number already in inventory: ${dupSerial.map((d: any) => `${d.serial_number} (${d.asset_tag})`).join(", ")}.`);
      }
      const given = rows.map((r: any) => r.asset_tag).filter(Boolean);
      const dupTag = given.length ? await trx("assets").whereIn("asset_tag", given).select("asset_tag") : [];
      if (dupTag.length) throw new ApiError(409, `Asset tag already in use: ${dupTag.map((d: any) => d.asset_tag).join(", ")}.`);

      const counters = new Map<string, number>();
      const nextTag = async (assetType: string, category: string | null): Promise<string> => {
        const p = prefixOf(assetType, category);
        if (!counters.has(p)) {
          const m = await trx.raw(
            `SELECT COALESCE(MAX(substring(asset_tag FROM '^${p}-([0-9]+)$')::int), 0) AS n FROM assets WHERE asset_tag ~ ?`,
            [`^${p}-[0-9]+$`]);
          counters.set(p, m.rows[0].n);
        }
        const n = (counters.get(p) as number) + 1;
        counters.set(p, n);
        return `${p}-${String(n).padStart(3, "0")}`;
      };

      for (const r of rows) {
        const tag: string = r.asset_tag ?? (await nextTag(r.asset_type, r.category));
        let asset: Asset;
        try {
          asset = new Asset({
            assetTag: tag, assetType: r.asset_type, category: r.category ?? r.asset_type, manufacturer: r.manufacturer,
            model: r.model, serialNumber: r.serial_number ?? noSerial(tag),
            // Ordered by another department: it goes straight to that department's inventory.
            status: r.department ? "Issued" : "Available", createdBy: email, updatedBy: email,
          });
        } catch (err) {
          throw new ApiError(400, `${r.description}: ${(err as Error).message}`);
        }
        const d = asset.data;
        const ins: any[] = await trx("assets").insert({
          asset_tag: d.assetTag, asset_type: d.assetType, category: d.category, manufacturer: d.manufacturer ?? null,
          model: d.model ?? null, serial_number: d.serialNumber ?? null, status: d.status,
          created_by: d.createdBy ?? null, updated_by: d.updatedBy ?? null, department: r.department ?? null,
          purchase_date: rr.date_received, purchase_cost: r.unit_price, supplier: rr.supplier,
        }).returning("id");
        const assetId = typeof ins[0] === "object" ? ins[0].id : ins[0];
        await trx("receiving_units").where("id", r.unit_id).update({ asset_tag: d.assetTag, asset_id: assetId });
        created.push(d.assetTag);
      }

      if (rr.pr_id) {
        const upd = await trx.raw(
          `UPDATE purchase_requests
              SET status = 'Delivered', completed_at = GREATEST(?::date, requested_at), updated_by = ?, updated_at = NOW()
            WHERE id = ? AND status = 'New'`, [rr.date_received, email, rr.pr_id]);
        prDelivered = upd.rowCount > 0;
      }
      await trx("receiving_reports").where("id", id).update({ status: "Received", updated_by: email, updated_at: trx.fn.now() });
    });

    for (const tag of created) {
      await audit.execute(email, "Create", "assets", tag, null, { source: `receiving report ${id}` }, req.ip || "");
    }
    await audit.execute(email, "Edit", "receiving_reports", String(id), { status: before },
      { status: "Received", assets: created, purchaseRequestDelivered: prDelivered }, req.ip || "");
    return res.status(200).json({ success: true, data: await getReport(id), createdAssets: created, purchaseRequestDelivered: prDelivered });
  } catch (err) {
    return fail(res, err, "Receive report");
  }
});

// ---------- signatures ----------

/** GET /receiving/signature: does the current user have a saved signature? */
router.get("/receiving/signature", async (req: Request, res: Response) => {
  try {
    const row = await db("user_signatures").where("user_id", userOf(req).userId).first();
    return res.status(200).json({ success: true, data: { hasSignature: Boolean(row), image: row?.image ?? null } });
  } catch (err) {
    return fail(res, err, "Load signature");
  }
});

/** PUT /receiving/signature  { image: "data:image/png;base64,..." }  (own signature only) */
router.put("/receiving/signature", async (req: Request, res: Response) => {
  try {
    const u = userOf(req);
    const image = cleanSignature(req.body?.image);
    await db.raw(
      `INSERT INTO user_signatures (user_id, image, updated_at) VALUES (?, ?, NOW())
       ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, updated_at = NOW()`, [u.userId, image]);
    await audit.execute(u.email, "Edit", "user_signatures", String(u.userId), null, { saved: true }, req.ip || "");
    return res.status(200).json({ success: true });
  } catch (err) {
    return fail(res, err, "Save signature");
  }
});

router.delete("/receiving/signature", async (req: Request, res: Response) => {
  try {
    const u = userOf(req);
    await db("user_signatures").where("user_id", u.userId).delete();
    await audit.execute(u.email, "Delete", "user_signatures", String(u.userId), { saved: true }, null, req.ip || "");
    return res.status(200).json({ success: true });
  } catch (err) {
    return fail(res, err, "Remove signature");
  }
});

/** POST /receiving/reports/:id/sign  { role, image? }  (no image = use your saved signature) */
router.post("/receiving/reports/:id/sign", async (req: Request, res: Response) => {
  try {
    const id = parseId(String(req.params.id));
    const u = userOf(req);
    const role = String(req.body?.role ?? "Received by");
    if (!SIGN_ROLES.includes(role)) throw new ApiError(400, `Role must be one of: ${SIGN_ROLES.join(", ")}.`);

    await db.transaction(async (trx) => {
      const rr = await trx("receiving_reports").where("id", id).forUpdate().first();
      if (!rr) throw new ApiError(404, "Receiving report not found.");
      let image: string;
      if (req.body?.image !== undefined) {
        image = cleanSignature(req.body.image);
        if (req.body.save === true) {
          await trx.raw(
            `INSERT INTO user_signatures (user_id, image, updated_at) VALUES (?, ?, NOW())
             ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, updated_at = NOW()`, [u.userId, image]);
        }
      } else {
        const saved = await trx("user_signatures").where("user_id", u.userId).first();
        if (!saved) throw new ApiError(400, "You have no saved signature. Draw or upload one first.");
        image = saved.image;
      }
      const existing = await trx("receiving_signatures").where({ rr_id: id, signer_role: role }).first();
      if (existing && rr.status === "Received") {
        throw new ApiError(409, "This report is already Received, so its signatures cannot be replaced.");
      }
      const who = await trx("users").where("id", u.userId).first();
      await trx.raw(
        `INSERT INTO receiving_signatures (rr_id, signer_role, signer_name, signer_email, image, signed_at)
         VALUES (?, ?, ?, ?, ?, NOW())
         ON CONFLICT (rr_id, signer_role) DO UPDATE
           SET signer_name = EXCLUDED.signer_name, signer_email = EXCLUDED.signer_email,
               image = EXCLUDED.image, signed_at = NOW()`,
        [id, role, who?.full_name ?? u.email, u.email, image]);
    });

    await audit.execute(u.email, "Edit", "receiving_reports", String(id), null, { signed: role }, req.ip || "");
    return res.status(200).json({ success: true, data: await getReport(id) });
  } catch (err) {
    return fail(res, err, "Sign report");
  }
});

export default router;

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";

const audits = vi.hoisted(() => [] as any[][]);
vi.mock("../src/application/services/CreateAuditLog", () => ({
  CreateAuditLog: class {
    async execute(...args: any[]) { audits.push(args); }
  },
}));

import { db } from "../src/infrastructure/database/db";
import rfqRoutes from "../src/presentation/routes/rfqRoutes";

const SECRET = "test-secret";
const USERS: Record<string, { userId: number; email: string; role: string }> = {
  support: { userId: 101, email: "support@x.com", role: "IT Support" },
  manager: { userId: 102, email: "manager@x.com", role: "IT Manager" },
  viewer: { userId: 103, email: "viewer@x.com", role: "Viewer" },
  proc: { userId: 104, email: "proc@x.com", role: "Procurement" },
};
const as = (k: string) => `Bearer ${jwt.sign(USERS[k], SECRET)}`;

const app = express();
app.use(express.json());
app.use(rfqRoutes);

beforeAll(() => { process.env.JWT_SECRET = SECRET; });
afterAll(async () => { await db.destroy(); });
beforeEach(async () => {
  audits.length = 0;
  await db.raw("TRUNCATE rfqs, purchase_requests RESTART IDENTITY CASCADE");
});

const post = (who: string, url: string, body: any = {}) => request(app).post(url).set("Authorization", as(who)).send(body);
const put = (who: string, url: string, body: any = {}) => request(app).put(url).set("Authorization", as(who)).send(body);
const get = (who: string, url: string) => request(app).get(url).set("Authorization", as(who));

const newPr = async () =>
  (await db("purchase_requests").insert({ pr_no: "PR-2026-00001", item_description: "POS printers", requester_name: "Ana", qty: 4, requested_at: "2026-11-01" }).returning("id"))[0].id;
const create = (extra: any = {}, who = "proc") => post(who, "/rfq/rfqs", { title: "POS thermal printer", qty: 4, ...extra });

/** An RFQ that is Sent to two vendors. */
const sent = async (extra: any = {}) => {
  const id = (await create(extra)).body.data.id;
  const a = (await post("proc", `/rfq/rfqs/${id}/vendors`, { vendor: "ETI" })).body.data.quotes[0].id;
  const b = (await post("proc", `/rfq/rfqs/${id}/vendors`, { vendor: "Microphase", contact: "Joy" })).body.data.quotes[1].id;
  await post("proc", `/rfq/rfqs/${id}/send`);
  return { id, a, b };
};

describe("access", () => {
  it("needs a login and a procurement or IT role", async () => {
    expect((await request(app).get("/rfq/rfqs")).status).toBe(401);
    expect((await get("viewer", "/rfq/rfqs")).status).toBe(403);
    expect((await get("proc", "/rfq/rfqs")).status).toBe(200);
    expect((await get("support", "/rfq/rfqs")).status).toBe(200);
  });

  it("IT Support cannot award or cancel", async () => {
    const { id, a } = await sent();
    await put("support", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 100 });
    expect((await post("support", `/rfq/rfqs/${id}/award`, { quoteId: a })).status).toBe(403);
    expect((await post("support", `/rfq/rfqs/${id}/cancel`, { reason: "x" })).status).toBe(403);
  });
});

describe("create and edit", () => {
  it("creates an RFQ number and validates input", async () => {
    const res = await create({ replyBy: "2999-01-01" });
    expect(res.status).toBe(201);
    expect(res.body.data.rfqNo).toMatch(/^RFQ-\d{4}-00001$/);
    expect(res.body.data.status).toBe("Draft");
    expect((await create({ title: "" })).status).toBe(400);
    expect((await create({ qty: 0 })).status).toBe(400);
    expect((await create({ replyBy: "2000-01-01" })).status).toBe(400);
    expect((await create({ prId: 999 })).status).toBe(400);
    expect(audits.some((a) => a[1] === "Create" && a[2] === "rfqs")).toBe(true);
  });

  it("links a purchase request and can be edited until awarded", async () => {
    const prId = await newPr();
    const id = (await create({ prId })).body.data.id;
    expect((await get("proc", `/rfq/rfqs/${id}`)).body.data.prNo).toBe("PR-2026-00001");
    const edited = await put("proc", `/rfq/rfqs/${id}`, { qty: 6, details: "Epson TM-T82" });
    expect(edited.body.data).toMatchObject({ qty: 6, details: "Epson TM-T82" });
    expect((await put("proc", `/rfq/rfqs/${id}`, {})).status).toBe(400);
  });
});

describe("vendors and sending", () => {
  it("cannot be sent without a vendor, and a vendor can be on a request only once", async () => {
    const id = (await create()).body.data.id;
    expect((await post("proc", `/rfq/rfqs/${id}/send`)).status).toBe(400);
    expect((await post("proc", `/rfq/rfqs/${id}/vendors`, { vendor: "ETI" })).status).toBe(201);
    expect((await post("proc", `/rfq/rfqs/${id}/vendors`, { vendor: "eti" })).status).toBe(409);
    expect((await post("proc", `/rfq/rfqs/${id}/vendors`, { vendor: "" })).status).toBe(400);
    expect((await post("proc", `/rfq/rfqs/${id}/send`)).body.data.status).toBe("Sent");
    expect((await post("proc", `/rfq/rfqs/${id}/send`)).status).toBe(409);
  });

  it("removes a vendor only before it replies", async () => {
    const { id, a, b } = await sent();
    expect((await request(app).delete(`/rfq/rfqs/${id}/vendors/${b}`).set("Authorization", as("proc"))).status).toBe(200);
    await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 100 });
    expect((await request(app).delete(`/rfq/rfqs/${id}/vendors/${a}`).set("Authorization", as("proc"))).status).toBe(409);
    expect((await request(app).delete(`/rfq/rfqs/${id}/vendors/9999`).set("Authorization", as("proc"))).status).toBe(404);
  });
});

describe("replies and comparison", () => {
  it("takes replies only after sending, validates them and marks the lowest", async () => {
    const id = (await create()).body.data.id;
    const a = (await post("proc", `/rfq/rfqs/${id}/vendors`, { vendor: "ETI" })).body.data.quotes[0].id;
    expect((await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 100 })).status).toBe(409); // still Draft
    await post("proc", `/rfq/rfqs/${id}/send`);
    expect((await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: -5 })).status).toBe(400);
    expect((await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: "abc" })).status).toBe(400);
    expect((await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 100, deliveryDays: -1 })).status).toBe(400);
  });

  it("totals the price by the quantity, finds the lowest and lets a reply be corrected", async () => {
    const { id, a, b } = await sent();
    await put("support", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 2500, deliveryDays: 7, validUntil: "2999-01-01", notes: "incl. VAT" });
    const r = await put("support", `/rfq/rfqs/${id}/quotes/${b}`, { unitPrice: 2300.5, deliveryDays: 14 });
    expect(r.body.data.lowestQuoteId).toBe(b);
    const qa = r.body.data.quotes.find((q: any) => q.id === a);
    expect(qa).toMatchObject({ unitPrice: 2500, total: 10000, deliveryDays: 7, replied: true, notes: "incl. VAT" });
    expect(r.body.data.quotes.find((q: any) => q.id === b).total).toBe(9202);

    const fixed = await put("support", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 2000 });
    expect(fixed.body.data.lowestQuoteId).toBe(a);

    const list = (await get("proc", "/rfq/rfqs")).body;
    expect(list[0]).toMatchObject({ vendors: 2, replies: 2, lowestTotal: 8000, status: "Sent" });
  });
});

describe("award and cancel", () => {
  it("awards a replied quote, copies the vendor and total to the purchase request and locks the RFQ", async () => {
    const prId = await newPr();
    const { id, a, b } = await sent({ prId });
    await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 2500 });

    const waiting = await post("proc", `/rfq/rfqs/${id}/award`, { quoteId: b });
    expect(waiting.status).toBe(409);
    expect(waiting.body.message).toMatch(/not replied/);

    const res = await post("manager", `/rfq/rfqs/${id}/award`, { quoteId: a });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "Awarded", awardedQuoteId: a });
    expect(res.body.purchaseRequestUpdated).toBe(true);
    const pr = await db("purchase_requests").where("id", prId).first();
    expect(pr.vendor).toBe("ETI");
    expect(Number(pr.est_cost)).toBe(10000);

    expect((await post("proc", `/rfq/rfqs/${id}/award`, { quoteId: a })).status).toBe(409);
    expect((await put("proc", `/rfq/rfqs/${id}`, { qty: 1 })).status).toBe(409);
    expect((await post("proc", `/rfq/rfqs/${id}/cancel`, { reason: "x" })).status).toBe(409);
    expect(audits.some((x) => x[2] === "rfqs" && x[5]?.status === "Awarded")).toBe(true);
  });

  it("does not touch a purchase request that is no longer New", async () => {
    const prId = await newPr();
    await db("purchase_requests").where("id", prId).update({ status: "Cancelled", completed_at: "2026-11-02", cancel_reason: "x" });
    const { id, a } = await sent({ prId });
    await put("proc", `/rfq/rfqs/${id}/quotes/${a}`, { unitPrice: 100 });
    const res = await post("proc", `/rfq/rfqs/${id}/award`, { quoteId: a });
    expect(res.body.purchaseRequestUpdated).toBe(false);
    expect((await db("purchase_requests").where("id", prId).first()).vendor).toBeNull();
  });

  it("is cancelled only with a reason", async () => {
    const id = (await create()).body.data.id;
    expect((await post("proc", `/rfq/rfqs/${id}/cancel`, {})).status).toBe(400);
    const res = await post("proc", `/rfq/rfqs/${id}/cancel`, { reason: "Item no longer needed" });
    expect(res.body.data).toMatchObject({ status: "Cancelled", cancelReason: "Item no longer needed" });
  });
});

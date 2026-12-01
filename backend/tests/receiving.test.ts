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
import receivingRoutes from "../src/presentation/routes/receivingRoutes";

const SECRET = "test-secret";
const USERS: Record<string, { userId: number; email: string; role: string }> = {
  support: { userId: 101, email: "support@x.com", role: "IT Support" },
  manager: { userId: 102, email: "manager@x.com", role: "IT Manager" },
  viewer: { userId: 103, email: "viewer@x.com", role: "Viewer" },
  proc: { userId: 104, email: "proc@x.com", role: "Procurement" },
};
const as = (k: string) => `Bearer ${jwt.sign(USERS[k], SECRET)}`;

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(receivingRoutes);

// A real 1x1 PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const laptopItem = { description: "ThinkPad T14", assetType: "Laptop", category: "Laptop", manufacturer: "Lenovo", model: "T14", qty: 2, unitPrice: 40000 };
const mouseItem = { description: "Wireless mouse", assetType: "Accessory", qty: 3, unitPrice: 500, tracked: false };

beforeAll(() => { process.env.JWT_SECRET = SECRET; });
afterAll(async () => { await db.destroy(); });
beforeEach(async () => {
  audits.length = 0;
  await db.raw("TRUNCATE receiving_reports, assets, purchase_requests RESTART IDENTITY CASCADE");
  await db.raw("TRUNCATE user_signatures");
  await db("assets").insert({ asset_tag: "LAP-012", asset_type: "Laptop", category: "Laptop", manufacturer: "Dell", model: "X", serial_number: "OLD-1", status: "Issued" });
});

const get_ = (id: number) => request(app).get(`/receiving/reports/${id}`).set("Authorization", as("support"));
const create = async (extra: any = {}, items: any[] = [laptopItem, mouseItem]) =>
  request(app).post("/receiving/reports").set("Authorization", as("support"))
    .send({ supplier: "ETI", company: "DFPI", receivedBy: "Ivy", items, ...extra });

const fillSerials = async (id: number, serials: string[], tags: (string | null)[] = []) => {
  const rep = (await request(app).get(`/receiving/reports/${id}`).set("Authorization", as("support"))).body.data;
  const units = rep.items.flatMap((i: any) => i.units);
  return request(app).put(`/receiving/reports/${id}/units`).set("Authorization", as("support"))
    .send({ units: units.map((u: any, n: number) => ({ id: u.id, serialNumber: serials[n], assetTag: tags[n] ?? null })) });
};

describe("access", () => {
  it("needs a login and an IT role", async () => {
    expect((await request(app).get("/receiving/reports")).status).toBe(401);
    expect((await request(app).get("/receiving/reports").set("Authorization", as("viewer"))).status).toBe(403);
    expect((await request(app).get("/receiving/reports").set("Authorization", as("proc"))).status).toBe(403);
    expect((await request(app).get("/receiving/reports").set("Authorization", as("support"))).status).toBe(200);
  });

  it("IT Support cannot return or receive", async () => {
    const id = (await create()).body.data.id;
    expect((await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("support"))).status).toBe(403);
    expect((await request(app).post(`/receiving/reports/${id}/return`).set("Authorization", as("support")).send({ reason: "x" })).status).toBe(403);
  });
});

describe("create and edit", () => {
  it("creates an RR number, one unit per tracked piece and none for untracked items", async () => {
    const res = await create();
    expect(res.status).toBe(201);
    expect(res.body.data.rrNo).toMatch(/^RR-\d{4}-00001$/);
    expect(res.body.data.status).toBe("Pending");
    expect(res.body.data.items[0].units).toHaveLength(2);
    expect(res.body.data.items[1].units).toHaveLength(0);
    expect(res.body.data.total).toBe(81500);
    expect(audits.some((a) => a[1] === "Create" && a[2] === "receiving_reports")).toBe(true);
  });

  it("validates input", async () => {
    expect((await create({ supplier: "" })).status).toBe(400);
    expect((await create({}, [])).status).toBe(400);
    expect((await create({}, [{ ...laptopItem, qty: 0 }])).status).toBe(400);
    expect((await create({ dateReceived: "2999-01-01" })).status).toBe(400);
    expect((await create({ prId: 999 })).status).toBe(400);
  });

  it("replaces the items when edited and refuses duplicate serials", async () => {
    const id = (await create()).body.data.id;
    const edited = await request(app).put(`/receiving/reports/${id}`).set("Authorization", as("support")).send({ items: [laptopItem] });
    expect(edited.status).toBe(200);
    expect(edited.body.data.items).toHaveLength(1);
    expect((await fillSerials(id, ["S1", "s1"])).status).toBe(400);
  });
});

describe("receive", () => {
  it("is refused while serial numbers are missing", async () => {
    const id = (await create()).body.data.id;
    const res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/serial number/i);
  });

  it("creates the assets with the next tags, marks the PR Delivered and locks the report", async () => {
    const pr = await db("purchase_requests").insert({ item_description: "Laptops", requester_name: "Ana", requested_at: "2026-11-01" }).returning("id");
    const id = (await create({ prId: pr[0].id, dateReceived: "2026-11-10" })).body.data.id;
    expect((await fillSerials(id, ["SN-A", "SN-B"])).status).toBe(200);

    const res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(200);
    expect(res.body.createdAssets).toEqual(["LAP-013", "LAP-014"]);
    expect(res.body.purchaseRequestDelivered).toBe(true);
    expect(res.body.data.status).toBe("Received");

    const assets = await db("assets").whereIn("asset_tag", ["LAP-013", "LAP-014"]).orderBy("asset_tag");
    expect(assets.map((a: any) => a.serial_number)).toEqual(["SN-A", "SN-B"]);
    expect(assets[0]).toMatchObject({ status: "Available", supplier: "ETI", manufacturer: "Lenovo" });
    expect(Number(assets[0].purchase_cost)).toBe(40000);
    expect(res.body.data.items[0].units.every((u: any) => u.assetId)).toBe(true);

    const prRow = await db("purchase_requests").where("id", pr[0].id).first();
    expect(prRow.status).toBe("Delivered");
    expect(audits.filter((a) => a[1] === "Create" && a[2] === "assets")).toHaveLength(2);

    expect((await request(app).put(`/receiving/reports/${id}`).set("Authorization", as("support")).send({ remarks: "x" })).status).toBe(409);
    expect((await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"))).status).toBe(409);
  });

  it("honours a typed tag and rejects a tag or serial already in inventory, changing nothing", async () => {
    const id = (await create({}, [laptopItem])).body.data.id;
    await fillSerials(id, ["SN-A", "SN-B"], ["LAP-012", null]);
    let res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/LAP-012/);

    await fillSerials(id, ["OLD-1", "SN-B"]);
    res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/OLD-1/);

    expect((await db("assets")).length).toBe(1);
    expect((await request(app).get(`/receiving/reports/${id}`).set("Authorization", as("manager"))).body.data.status).toBe("Pending");
  });

  it("rolls back every asset when one piece fails", async () => {
    const id = (await create({}, [laptopItem, { ...laptopItem, model: "", description: "No model" }])).body.data.id;
    await fillSerials(id, ["A", "B", "C", "D"]);
    const res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(400);
    expect((await db("assets")).length).toBe(1);
  });
});

describe("accessories ordered by other departments", () => {
  const mouse = { description: "Wireless mouse", assetType: "Accessory", category: "Mouse", manufacturer: "Logitech", model: "M185", qty: 3, unitPrice: 450, department: "Finance" };
  const lan = { description: "USB LAN adapter", assetType: "Accessory", category: "LAN Adapter", manufacturer: "TP-Link", model: "UE300", qty: 2, unitPrice: 600 };

  it("go into inventory without serial numbers, tagged by category and issued to the ordering department", async () => {
    const created = await create({}, [mouse, lan]);
    expect(created.body.data.items[0].serialRequired).toBe(false);
    expect(created.body.data.items[0].units).toHaveLength(3);

    const id = created.body.data.id;
    const res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(200);
    expect(res.body.createdAssets).toEqual(["MOU-001", "MOU-002", "MOU-003", "LAN-001", "LAN-002"]);

    const rows = await db("assets").whereIn("asset_tag", res.body.createdAssets).orderBy("asset_tag");
    const m = rows.find((a: any) => a.asset_tag === "MOU-001");
    expect(m).toMatchObject({ asset_type: "Accessory", category: "Mouse", status: "Issued", department: "Finance", serial_number: "N/A-MOU-001" });
    const l = rows.find((a: any) => a.asset_tag === "LAN-001");
    expect(l).toMatchObject({ category: "LAN Adapter", status: "Available", department: null });
  });

  it("keep counting from the last tag on the next report and never clash on the placeholder serial", async () => {
    for (let n = 0; n < 2; n++) {
      const id = (await create({}, [{ ...mouse, qty: 2 }])).body.data.id;
      expect((await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"))).status).toBe(200);
    }
    const tags = (await db("assets").where("category", "Mouse").orderBy("asset_tag")).map((a: any) => a.asset_tag);
    expect(tags).toEqual(["MOU-001", "MOU-002", "MOU-003", "MOU-004"]);
  });

  it("still use a real serial number when one is entered, and refuse a duplicate", async () => {
    const id = (await create({}, [{ ...mouse, qty: 2 }])).body.data.id;
    await fillSerials(id, ["MS-1", "MS-2"]);
    expect((await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"))).status).toBe(200);
    expect((await db("assets").where("asset_tag", "MOU-001").first()).serial_number).toBe("MS-1");

    const again = (await create({}, [{ ...mouse, qty: 1 }])).body.data.id;
    await fillSerials(again, ["MS-1"]);
    const res = await request(app).post(`/receiving/reports/${again}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/MS-1/);
  });

  it("still need brand and model, and laptops still need serials", async () => {
    let id = (await create({}, [{ ...mouse, model: "" }])).body.data.id;
    let res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/brand and model/i);

    id = (await create({}, [laptopItem])).body.data.id;
    res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/serial number/i);
  });

  it("an item marked not tracked stays on the report only", async () => {
    const id = (await create({}, [{ ...mouse, tracked: false }])).body.data.id;
    const res = await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect(res.body.createdAssets).toEqual([]);
    expect(await db("assets").where("category", "Mouse")).toHaveLength(0);
  });
});

describe("return and reopen", () => {
  it("needs a reason, then can be reopened", async () => {
    const id = (await create()).body.data.id;
    expect((await request(app).post(`/receiving/reports/${id}/return`).set("Authorization", as("manager")).send({})).status).toBe(400);
    const r = await request(app).post(`/receiving/reports/${id}/return`).set("Authorization", as("manager")).send({ reason: "Wrong model" });
    expect(r.body.data).toMatchObject({ status: "Returned", returnReason: "Wrong model" });
    expect((await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"))).status).toBe(409);
    expect((await request(app).post(`/receiving/reports/${id}/reopen`).set("Authorization", as("support"))).body.data.status).toBe("Pending");
  });

  it("follows Pending -> Under Review only once", async () => {
    const id = (await create()).body.data.id;
    expect((await request(app).post(`/receiving/reports/${id}/review`).set("Authorization", as("support"))).body.data.status).toBe("Under Review");
    expect((await request(app).post(`/receiving/reports/${id}/review`).set("Authorization", as("support"))).status).toBe(409);
  });
});

describe("signatures", () => {
  it("saves one signature per user and uses only your own", async () => {
    const id = (await create()).body.data.id;
    expect((await request(app).post(`/receiving/reports/${id}/sign`).set("Authorization", as("support")).send({ role: "Received by" })).status).toBe(400);

    expect((await request(app).put("/receiving/signature").set("Authorization", as("support")).send({ image: PNG })).status).toBe(200);
    expect((await request(app).get("/receiving/signature").set("Authorization", as("support"))).body.data.hasSignature).toBe(true);
    expect((await request(app).get("/receiving/signature").set("Authorization", as("manager"))).body.data.hasSignature).toBe(false);

    const signed = await request(app).post(`/receiving/reports/${id}/sign`).set("Authorization", as("support")).send({ role: "Received by" });
    expect(signed.status).toBe(200);
    expect(signed.body.data.signatures[0]).toMatchObject({ role: "Received by", name: "Ivy Support", email: "support@x.com" });
    expect((await request(app).post(`/receiving/reports/${id}/sign`).set("Authorization", as("manager")).send({ role: "Received by" })).status).toBe(400); // the manager has no saved signature
  });

  it("rejects non-PNG, SVG and oversized images", async () => {
    const put = (image: any) => request(app).put("/receiving/signature").set("Authorization", as("support")).send({ image });
    expect((await put("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).status).toBe(400);
    expect((await put("data:image/png;base64," + Buffer.from("not a png at all").toString("base64"))).status).toBe(400);
    expect((await put("data:image/png;base64," + Buffer.concat([Buffer.from("89504e47", "hex"), Buffer.alloc(210 * 1024)]).toString("base64"))).status).toBe(400);
    expect((await put(123)).status).toBe(400);
  });

  it("only Received by can be signed, and the signature locks once the report is Received", async () => {
    const id = (await create({}, [laptopItem])).body.data.id;
    const sign = (who: string, role?: string) =>
      request(app).post(`/receiving/reports/${id}/sign`).set("Authorization", as(who)).send({ ...(role ? { role } : {}), image: PNG });
    expect((await sign("support", "Checked by")).status).toBe(400);
    expect((await sign("manager", "Approved by")).status).toBe(400);
    expect((await sign("support")).status).toBe(200); // the role defaults to Received by
    expect((await sign("support", "Received by")).status).toBe(200); // replace while open

    await fillSerials(id, ["S1", "S2"]);
    await request(app).post(`/receiving/reports/${id}/receive`).set("Authorization", as("manager"));
    expect((await sign("support", "Received by")).status).toBe(409);
    const shown = (await get_(id)).body.data.signatures;
    expect(shown.map((x: any) => x.role)).toEqual(["Received by"]);
  });
});

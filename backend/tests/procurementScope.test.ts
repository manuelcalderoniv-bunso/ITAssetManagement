import { describe, it, expect, beforeAll } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { procurementScope } from "../src/presentation/middlewares/procurementScope";

const SECRET = "test-secret";
const tokenFor = (role: string) => `Bearer ${jwt.sign({ userId: 1, email: `${role}@x.com`, role }, SECRET)}`;

// every path answers 200, so a 403 can only come from procurementScope
const app = express();
app.use("/api", procurementScope);
app.use("/api", (req, res) => res.json({ ok: true, path: req.path }));

beforeAll(() => { process.env.JWT_SECRET = SECRET; });

const get = (path: string, auth?: string) => {
  const r = request(app).get(`/api${path}`);
  return auth ? r.set("Authorization", auth) : r;
};

describe("a Procurement user", () => {
  it.each(["/procurement/requests", "/procurement/requests/5/deliver", "/rfq/rfqs", "/rfq/rfqs/1/award", "/auth/login", "/auth/me", "/audit/logout"])(
    "can reach %s",
    async (path) => {
      expect((await get(path, tokenFor("Procurement"))).status).toBe(200);
    }
  );

  it.each([
    "/assets", "/assets/LAP-001", "/dashboard/stats", "/dashboard/warranty-details", "/dashboard/recent-activities", "/spare/overview",
    "/storage/alerts", "/licenses", "/receiving/reports", "/auditlogs", "/audit/logs", "/auth/users", "/auth/users/3/approve", "/warranty",
  ])("cannot reach %s", async (path) => {
    const res = await get(path, tokenFor("Procurement"));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("cannot sneak in with a look-alike, a different case, or a path trick", async () => {
    for (const path of ["/procurement-x", "/procurementx/requests", "/rfqs", "/Assets", "/ASSETS/1", "/procurement/../assets", "/procurement//x", "/%61ssets"]) {
      const res = await get(path, tokenFor("Procurement"));
      // the first two are not under /procurement or /rfq; the case variants of other areas must stay blocked too
      expect([403], path).toContain(res.status);
    }
    expect((await get("/PROCUREMENT/requests", tokenFor("Procurement"))).status).toBe(200); // same area, different case
  });

  it("is blocked for write calls too", async () => {
    const token = tokenFor("Procurement");
    expect((await request(app).post("/api/assets").set("Authorization", token).send({})).status).toBe(403);
    expect((await request(app).delete("/api/assets/LAP-001").set("Authorization", token)).status).toBe(403);
    expect((await request(app).put("/api/spare/levels/Laptop").set("Authorization", token).send({})).status).toBe(403);
  });
});

describe("everyone else", () => {
  it("is not affected", async () => {
    for (const role of ["Super Admin", "IT Manager", "IT Administrator", "IT Support", "Viewer"]) {
      expect((await get("/assets", tokenFor(role))).status).toBe(200);
      expect((await get("/dashboard/stats", tokenFor(role))).status).toBe(200);
    }
  });

  it("requests with no token, a broken token or a token signed with another secret pass through to the route's own check", async () => {
    expect((await get("/assets")).status).toBe(200);
    expect((await get("/assets", "Bearer not-a-token")).status).toBe(200);
    expect((await get("/assets", `Bearer ${jwt.sign({ role: "Procurement" }, "another-secret")}`)).status).toBe(200);
    expect((await get("/assets", "Basic abc")).status).toBe(200);
  });
});

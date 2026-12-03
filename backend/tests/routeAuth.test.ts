import { describe, it, expect, vi, beforeAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";

// No database in this test: any query fails, so a request that gets past the login check
// ends in a handled error, never in data.
vi.mock("../src/infrastructure/database/db", () => {
  const fail = () => { throw new Error("no database in this test"); };
  const db: any = vi.fn(fail);
  db.raw = vi.fn(fail);
  db.transaction = vi.fn(fail);
  return { db };
});
vi.mock("../src/application/services/CreateAuditLog", () => ({
  CreateAuditLog: class {
    execute = vi.fn(async () => undefined);
  },
}));

import app from "../src/presentation/app";

const SECRET = "test-secret";
const tokenFor = (role: string) => `Bearer ${jwt.sign({ userId: 1, email: `${role}@test.local`, role }, SECRET)}`;

beforeAll(() => {
  process.env.JWT_SECRET = SECRET;
});

// Every one of these used to answer without a login.
const PROTECTED: Array<[string, string]> = [
  ["get", "/api/assets"],
  ["post", "/api/assets"],
  ["get", "/api/assets/tag/LAP-001"],
  ["put", "/api/assets/LAP-001"],
  ["delete", "/api/assets/LAP-001"],
  ["get", "/api/dashboard/stats"],
  ["get", "/api/dashboard/recent-activities"],
  ["get", "/api/dashboard/assignment-history"],
  ["get", "/api/dashboard/by-category"],
  ["get", "/api/dashboard/by-department"],
  ["get", "/api/dashboard/warranty-expiry"],
  ["get", "/api/dashboard/warranty-details"],
  ["get", "/api/dashboard/asset-extras"],
  ["get", "/api/audit-logs"],
  ["post", "/api/audit/logout"],
  ["get", "/api/licenses"],
  ["get", "/api/licenses/1/assignments"],
  ["get", "/api/storage/overview"],
  ["get", "/api/storage/alerts"],
  ["get", "/api/storage/services/1/readings"],
  ["get", "/api/spare/overview"],
  ["get", "/api/spare/items/1/movements"],
  ["get", "/api/spare/requests"],
];

describe("login is required", () => {
  it.each(PROTECTED)("%s %s without a token is 401", async (method, url) => {
    const res = await (request(app) as any)[method](url);
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it.each(PROTECTED)("%s %s with a bad token is 401", async (method, url) => {
    const res = await (request(app) as any)[method](url).set("Authorization", "Bearer not-a-token");
    expect(res.status).toBe(401);
  });
});

describe("Viewer is read-only in licences, storage and spare", () => {
  const WRITES: Array<[string, string]> = [
    ["post", "/api/licenses"],
    ["put", "/api/licenses/1"],
    ["delete", "/api/licenses/1"],
    ["post", "/api/licenses/1/assign"],
    ["post", "/api/license-assignments/1/release"],
    ["post", "/api/storage/services"],
    ["post", "/api/storage/services/1/readings"],
    ["post", "/api/storage/alerts/1/acknowledge"],
    ["post", "/api/spare/items"],
    ["post", "/api/spare/items/1/adjust"],
    ["post", "/api/spare/requests/1/approve"],
    ["post", "/api/spare/requests/1/cancel"],
    ["post", "/api/spare/requests/1/issue"],
  ];

  it.each(WRITES)("Viewer: %s %s is 403", async (method, url) => {
    const res = await (request(app) as any)[method](url).set("Authorization", tokenFor("Viewer")).send({});
    expect(res.status).toBe(403);
  });

  it("a Viewer may still ask for a spare (gets past the role check)", async () => {
    const res = await request(app).post("/api/spare/requests").set("Authorization", tokenFor("Viewer")).send({});
    expect([401, 403]).not.toContain(res.status);
  });

  it("IT Support may change licences (gets past the role check)", async () => {
    const res = await request(app).post("/api/licenses").set("Authorization", tokenFor("IT Support")).send({});
    expect([401, 403]).not.toContain(res.status);
  });
});

describe("asset changes need an IT role", () => {
  const WRITES: Array<[string, string]> = [
    ["post", "/api/assets"],
    ["put", "/api/assets/LAP-001"],
    ["post", "/api/assets/LAP-001/assign"],
    ["delete", "/api/assets/LAP-001"],
  ];

  it.each(WRITES)("Viewer: %s %s is 403", async (method, url) => {
    const res = await (request(app) as any)[method](url).set("Authorization", tokenFor("Viewer")).send({ status: "Available" });
    expect(res.status).toBe(403);
  });

  it("a Viewer may still read the asset list (gets past the login and role checks)", async () => {
    const res = await request(app).get("/api/assets").set("Authorization", tokenFor("Viewer"));
    expect([401, 403]).not.toContain(res.status);
  });

  it("IT Support gets past the role check on a change", async () => {
    const res = await request(app).put("/api/assets/LAP-001").set("Authorization", tokenFor("IT Support")).send({ status: "Available" });
    expect([401, 403]).not.toContain(res.status);
  });
});

import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { checkServerConfig, readServerConfig } from "../src/infrastructure/config/env";
import { rateLimit, securityHeaders } from "../src/presentation/middlewares/security";

const SAFE = {
  NODE_ENV: "production",
  JWT_SECRET: "x".repeat(48),
  DB_HOST: "localhost",
  DB_NAME: "IT_Asset_Management",
  DB_USER: "itasset_user",
  DB_PASSWORD: "secret",
  TLS_CERT_FILE: "c.pem",
  TLS_KEY_FILE: "k.pem",
};

describe("production settings", () => {
  it("accepts a complete, safe production setup", () => {
    expect(() => checkServerConfig(SAFE)).not.toThrow();
  });

  it.each([
    ["a short JWT secret", { JWT_SECRET: "short" }, /JWT_SECRET must be at least 32/],
    ["no JWT secret", { JWT_SECRET: "" }, /JWT_SECRET is not set/],
    ["the postgres superuser", { DB_USER: "postgres" }, /not the postgres superuser/],
    ["no database password", { DB_PASSWORD: "" }, /DB_PASSWORD is not set/],
    ["plain HTTP", { TLS_CERT_FILE: "", TLS_KEY_FILE: "" }, /Production needs HTTPS/],
    ["half a certificate", { TLS_KEY_FILE: "" }, /both TLS_CERT_FILE and TLS_KEY_FILE/],
  ])("refuses %s", (_label, change, message) => {
    expect(() => checkServerConfig({ ...SAFE, ...change })).toThrow(message);
  });

  it("allows plain HTTP behind a reverse proxy that handles HTTPS", () => {
    expect(() => checkServerConfig({ ...SAFE, TLS_CERT_FILE: "", TLS_KEY_FILE: "", TRUST_PROXY: "loopback" })).not.toThrow();
  });

  it("does not allow the Vite dev origin in production", () => {
    expect(readServerConfig({ NODE_ENV: "production" }).corsOrigins).toEqual([]);
    expect(readServerConfig({ NODE_ENV: "development" }).corsOrigins).toContain("http://localhost:5173");
  });
});

describe("security middleware", () => {
  it("sends the security headers, and HSTS only when asked", async () => {
    const app = express();
    app.use(securityHeaders(true));
    app.get("/", (_req, res) => { res.send("ok"); });
    const res = await request(app).get("/");
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["strict-transport-security"]).toBeDefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("blocks after too many attempts with 429", async () => {
    const app = express();
    app.use(rateLimit({ windowMs: 60_000, max: 3, key: () => "same", message: "slow down" }));
    app.get("/", (_req, res) => { res.send("ok"); });
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await request(app).get("/")).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });
});

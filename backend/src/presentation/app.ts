import path from "path";
import fs from "fs";
import express, { Request } from "express";
import cors from "cors";
import swaggerUi from "swagger-ui-express";
import swaggerJSDoc from "swagger-jsdoc";
import warrantyRoutes from "./routes/warrantyRoutes";
import assetRoutes from "./routes/assetRoutes";
import authRoutes from "./routes/authRoutes";
import auditRoutes from "./routes/auditRoutes";
import dashboardRoutes from "./routes/dashboardRoutes";
import licenseRoutes from "./routes/licenseRoutes";
import storageRoutes from "./routes/storageRoutes";
import spareRoutes from "./routes/spareRoutes";
import procurementRoutes from "./routes/procurementRoutes";
import receivingRoutes from "./routes/receivingRoutes";
import rfqRoutes from "./routes/rfqRoutes";
import { procurementScope } from "./middlewares/procurementScope";
import { securityHeaders, noStore, rateLimit, errorHandler } from "./middlewares/security";
import { readServerConfig } from "../infrastructure/config/env";

const config = readServerConfig();
const app = express();

app.disable("x-powered-by");
app.set("trust proxy", config.trustProxy);
app.use(securityHeaders(config.isProduction));

// The built frontend is served by this server (same origin), so the browser needs no CORS.
// CORS_ORIGIN only lists extra origins, e.g. the Vite dev server.
app.use(
  "/api",
  cors({
    origin: (origin, done) => done(null, !origin || config.corsOrigins.includes(origin)),
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);
app.use(express.json({ limit: "1mb" }));
app.use("/api", noStore);

const loginKey = (req: Request) => `${req.ip}|${String(req.body?.email ?? "").toLowerCase()}`;
app.use(
  "/api/auth/login",
  rateLimit({ windowMs: 15 * 60 * 1000, max: 10, key: loginKey, message: "Too many sign-in attempts. Try again in 15 minutes." })
);
app.use(
  "/api/auth/register",
  rateLimit({ windowMs: 60 * 60 * 1000, max: 5, key: (req) => String(req.ip), message: "Too many sign-up attempts. Try again later." })
);

app.use("/api", procurementScope);

// API documentation is for development only.
if (!config.isProduction) {
  const swaggerSpec = swaggerJSDoc({
    definition: {
      openapi: "3.0.0",
      info: {
        title: "IT Asset Management API",
        version: "1.0.0",
        description: "API Documentation for IT Asset Management System",
      },
    },
    apis: ["./src/presentation/routes/*.ts"],
  });
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

app.use("/api", rfqRoutes);
app.use("/api", assetRoutes);
app.use("/api", authRoutes);
app.use("/api", auditRoutes);
app.use("/api", dashboardRoutes);
app.use("/api", warrantyRoutes);
app.use("/api", licenseRoutes);
app.use("/api", storageRoutes);
app.use("/api", spareRoutes);
app.use("/api", procurementRoutes);
app.use("/api", receivingRoutes);

// Unknown API paths answer in the standard envelope, not with an HTML page.
app.use("/api", (_req, res) => {
  res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
});

// Built frontend (production): static files, and index.html for every screen route.
if (config.frontendDist) {
  const dist = path.resolve(config.frontendDist);
  const indexHtml = path.join(dist, "index.html");
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`FRONTEND_DIST has no index.html: ${dist}. Run "npm run build" in frontend/frontend-ui first.`);
  }
  app.use(express.static(dist, { index: false, redirect: false, maxAge: "1h" }));
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(indexHtml);
  });
}

app.use(errorHandler);

export default app;

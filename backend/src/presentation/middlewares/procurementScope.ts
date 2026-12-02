import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

/**
 * Keeps the Procurement role inside its own part of the API. Mount it once in app.ts, before the routes:
 *   app.use("/api", procurementScope);
 * A signed-in Procurement user may call the purchase request log, requests for quotation, sign in / "who am I"
 * and the sign-out log. Everything else (assets, dashboard, spare, storage, licences, receiving...) is 403,
 * so the data stays hidden even if someone calls the API directly instead of using the screens.
 * Other roles, and requests without a valid token, pass through untouched: the routes decide those.
 */
export const PROCUREMENT_ROLE = "Procurement";

export const PROCUREMENT_API = ["/procurement", "/rfq", "/auth/login", "/auth/me", "/audit/logout"];

function isAllowed(path: string): boolean {
  const p = path.toLowerCase();
  if (/\.\.|%|\/\//.test(p)) return false; // odd paths are never in scope
  return PROCUREMENT_API.some((a) => p === a || p.startsWith(`${a}/`));
}

export function procurementScope(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  const secret = process.env.JWT_SECRET;
  if (!header || !header.startsWith("Bearer ") || !secret) return next();

  let role: unknown;
  try {
    const decoded = jwt.verify(header.slice(7), secret);
    role = typeof decoded === "string" ? undefined : decoded.role;
  } catch {
    return next(); // not a valid token: the route's own login check answers 401
  }

  if (role !== PROCUREMENT_ROLE || isAllowed(req.path)) return next();
  res.status(403).json({ success: false, error: { code: "FORBIDDEN", message: "Insufficient permissions" } });
}

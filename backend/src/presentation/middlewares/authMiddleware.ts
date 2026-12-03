import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export interface AuthUser {
  userId: number;
  email: string;
  role: string;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export function authMiddleware(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Response | void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      error: { code: "UNAUTHORIZED", message: "Authentication required" },
    });
  }

  const token = authHeader.slice(7);
  const secret = process.env.JWT_SECRET;

  if (!secret) {
    console.error("JWT_SECRET is not configured");
    return res.status(500).json({
      success: false,
      error: { code: "CONFIG_ERROR", message: "Server configuration error" },
    });
  }

  try {
    const decoded = jwt.verify(token, secret) as AuthUser;
    req.user = {
      userId: decoded.userId,
      email: decoded.email,
      role: decoded.role,
    };
    next();
  } catch {
    return res.status(401).json({
      success: false,
      error: { code: "INVALID_TOKEN", message: "Invalid or expired token" },
    });
  }
}

export function requireRole(...roles: string[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): Response | void => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Authentication required" },
      });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: { code: "FORBIDDEN", message: "Insufficient permissions" },
      });
    }
    next();
  };
}

/** Roles that may change inventory data (assets, licences, storage, spare). Viewer and Procurement only read. */
export const IT_ROLES = ["Super Admin", "IT Administrator", "IT Manager", "IT Support"];

/**
 * Lets every signed-in user read (GET), but only the given roles change anything.
 * Mount after authMiddleware. `open` lists "METHOD /path" pairs any signed-in user may still call.
 */
export function writesNeedRole(roles: string[], open: Array<[string, RegExp]> = []) {
  const check = requireRole(...roles);
  return (req: AuthRequest, res: Response, next: NextFunction): Response | void => {
    if (req.method === "GET" || req.method === "HEAD") return next();
    if (open.some(([method, path]) => method === req.method && path.test(req.originalUrl.split("?")[0]))) return next();
    return check(req, res, next);
  };
}

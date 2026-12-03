import { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * Browser security headers. The built frontend only loads its own files, so the
 * Content-Security-Policy allows nothing from other sites. Inline styles are allowed
 * because the charts and print views use style attributes.
 */
export function securityHeaders(useHsts: boolean): RequestHandler {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=()");
    if (useHsts) res.setHeader("Strict-Transport-Security", "max-age=15552000");
    res.removeHeader("X-Powered-By");
    next();
  };
}

/** API answers must never be cached by the browser or a proxy: they hold company data. */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  next();
}

/**
 * Small in-memory limiter for sign-in and sign-up, to slow down password guessing.
 * One server process is assumed (the internal deployment); counts reset on restart.
 */
export function rateLimit(options: {
  windowMs: number;
  max: number;
  key: (req: Request) => string;
  message: string;
}): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, options.windowMs);
  sweep.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const k = options.key(req);
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      hits.set(k, entry);
    }
    entry.count += 1;
    if (entry.count > options.max) {
      res.setHeader("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ success: false, error: { code: "TOO_MANY_REQUESTS", message: options.message } });
      return;
    }
    next();
  };
}

/** Last-resort handler: logs the error on the server and answers without internal details. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const status = (err as { status?: number; type?: string })?.status;
  if (status === 400 || status === 413) {
    // Malformed or oversized JSON body from express.json().
    res.status(status).json({
      success: false,
      error: { code: status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST", message: status === 413 ? "Request is too large" : "Malformed request" },
    });
    return;
  }
  console.error("Unhandled error:", err);
  res.status(500).json({ success: false, error: { code: "INTERNAL_ERROR", message: "Something went wrong" } });
}

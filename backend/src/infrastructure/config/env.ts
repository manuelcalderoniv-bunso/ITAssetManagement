/**
 * Reads and checks the server settings from the environment (backend/.env).
 * In production the server refuses to start with unsafe settings rather than
 * running half-protected.
 */

export interface ServerConfig {
  isProduction: boolean;
  port: number;
  host: string;
  /** Extra origins allowed to call the API from a browser (comma-separated CORS_ORIGIN). Empty = same origin only. */
  corsOrigins: string[];
  /** Built frontend folder to serve from the same server, or null when the frontend is served elsewhere. */
  frontendDist: string | null;
  tlsCertFile: string | null;
  tlsKeyFile: string | null;
  /** Express "trust proxy" value; only set when a reverse proxy sits in front of the API. */
  trustProxy: string | false;
}

const MIN_SECRET_LENGTH = 32;

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

/** Throws when a setting is missing or unsafe. Called once at start-up by server.ts. */
export function checkServerConfig(env: NodeJS.ProcessEnv = process.env): void {
  const isProduction = env.NODE_ENV === "production";
  const problems: string[] = [];

  const secret = env.JWT_SECRET ?? "";
  if (!secret) problems.push("JWT_SECRET is not set.");
  else if (isProduction && secret.length < MIN_SECRET_LENGTH) {
    problems.push(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters in production.`);
  }

  for (const key of ["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD"]) {
    if (isProduction && !env[key]) problems.push(`${key} is not set.`);
  }
  if (isProduction && env.DB_USER === "postgres") {
    problems.push("DB_USER must be the dedicated application user, not the postgres superuser.");
  }

  if (Boolean(env.TLS_CERT_FILE) !== Boolean(env.TLS_KEY_FILE)) {
    problems.push("Set both TLS_CERT_FILE and TLS_KEY_FILE, or neither.");
  }

  // Passwords and tokens must not cross the network in clear text.
  const tlsHere = Boolean(env.TLS_CERT_FILE && env.TLS_KEY_FILE);
  const tlsAtProxy = Boolean(env.TRUST_PROXY?.trim());
  if (isProduction && !tlsHere && !tlsAtProxy && env.ALLOW_INSECURE_HTTP !== "true") {
    problems.push("Production needs HTTPS: set TLS_CERT_FILE and TLS_KEY_FILE (or TRUST_PROXY when a reverse proxy handles HTTPS).");
  }

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) problems.push("PORT must be a valid port number.");

  if (problems.length) {
    throw new Error(`Unsafe or missing server settings:\n - ${problems.join("\n - ")}`);
  }
}

/** Reads the settings without checking them (the app is also built in tests). */
export function readServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const isProduction = env.NODE_ENV === "production";
  const trust = env.TRUST_PROXY?.trim();

  return {
    isProduction,
    port: Number(env.PORT ?? 3000),
    host: env.HOST || "0.0.0.0",
    corsOrigins: isProduction ? list(env.CORS_ORIGIN) : [...list(env.CORS_ORIGIN), "http://localhost:5173"],
    frontendDist: env.FRONTEND_DIST || null,
    tlsCertFile: env.TLS_CERT_FILE || null,
    tlsKeyFile: env.TLS_KEY_FILE || null,
    trustProxy: trust ? trust : false,
  };
}

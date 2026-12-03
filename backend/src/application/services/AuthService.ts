import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { db } from "../../infrastructure/database/db";

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  fullName: string;
  email: string;
  password: string;
  departmentId?: number | null;
}

/** New self-service accounts start inactive and with the least access; an admin raises the role. */
export const NEW_ACCOUNT_ROLE = "Viewer";

/** Messages that are safe to show the person signing up. Anything else becomes a generic message. */
export const REGISTRATION_MESSAGES = [
  "Email is already registered",
  "Password must be at least 8 characters",
  "Password is too long",
  "Enter a valid email address",
  "Full name is too long",
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Compared against when the email is unknown, so both cases take the same time.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

export class AuthService {
  async login({ email, password }: LoginRequest, ip: string | null = null) {
    const user = await db("users").whereRaw("lower(email) = lower(?)", [String(email).trim()]).first();

    // Same message (and the same time) for unknown user and wrong password — do not leak which.
    const ok = await bcrypt.compare(String(password), user?.password ?? DUMMY_HASH);
    if (!user || !ok) {
      throw new Error("Invalid email or password");
    }

    if (!user.is_active) {
      throw new Error("Account is pending approval");
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("Server configuration error");

    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      secret,
      { expiresIn: (process.env.JWT_EXPIRES_IN ?? "8h") as jwt.SignOptions["expiresIn"] }
    );

    await db("audit_logs").insert({
      user_name: user.email,
      action: "Login",
      table_name: "users",
      record_id: user.email,
      new_value: JSON.stringify({ role: user.role }),
      ip_address: ip,
    });

    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
      },
    };
  }

  async register({ fullName, email, password, departmentId }: RegisterRequest, ip: string | null = null) {
    email = String(email).trim();
    fullName = String(fullName).trim();
    password = String(password);
    if (!EMAIL_RE.test(email) || email.length > 255) throw new Error("Enter a valid email address");
    if (fullName.length > 160) throw new Error("Full name is too long");
    if (password.length < 8) throw new Error("Password must be at least 8 characters");
    if (password.length > 72) throw new Error("Password is too long"); // bcrypt ignores anything past 72 bytes

    const existing = await db("users").whereRaw("lower(email) = lower(?)", [email]).first();
    if (existing) {
      throw new Error("Email is already registered");
    }

    const hash = await bcrypt.hash(password, 12);

    const [row] = await db("users")
      .insert({
        full_name: fullName,
        email,
        password: hash,
        role: NEW_ACCOUNT_ROLE,
        department_id: departmentId ?? null,
        is_active: false,
      })
      .returning(["id", "email", "full_name", "role", "is_active"]);

    await db("audit_logs").insert({
      user_name: email,
      action: "Create",
      table_name: "users",
      record_id: email,
      new_value: JSON.stringify({ full_name: fullName, role: NEW_ACCOUNT_ROLE }),
      ip_address: ip,
    });

    return row;
  }

  async me(userId: number) {
    const user = await db("users")
      .select("id", "email", "full_name", "role", "is_active")
      .where({ id: userId })
      .first();
    if (!user) throw new Error("User not found");
    return user;
  }

  async listPending() {
    return db("users")
      .select("id", "email", "full_name", "role", "created_at", "is_active")
      .orderBy("created_at", "desc");
  }

  async approve(userId: number, actorEmail: string) {
    const user = await db("users").where({ id: userId }).first();
    if (!user) throw new Error("User not found");

    await db("users").where({ id: userId }).update({ is_active: true });

    await db("audit_logs").insert({
      user_name: actorEmail,
      action: "Edit",
      table_name: "users",
      record_id: user.email,
      old_value: JSON.stringify({ is_active: false }),
      new_value: JSON.stringify({ is_active: true }),
      ip_address: null,
    });

    return { id: userId, is_active: true };
  }
}

import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";

export type Role = "operator" | "driver";

export type Session = {
  uid: string;
  email: string;
  name: string;
  role: Role;
  operatorId: string;
  vehicleId: string | null;
  /**
   * Matches users.session_version at sign-in. The operator can bump it
   * (deactivate, reassign bus, reset password) to revoke this cookie
   * immediately instead of waiting for the 30-day JWT expiry.
   * Optional so cookies issued before this column existed still verify.
   */
  sessionVersion?: number;
  /** True when the operator handed over a temporary password that the
   *  driver must replace before broadcasting. */
  mustChangePassword?: boolean;
};

const COOKIE = "transport_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

function key(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("AUTH_SECRET is not set");
  return new TextEncoder().encode(s);
}

export async function setSession(s: Session): Promise<void> {
  const token = await new SignJWT({ ...s })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(key());

  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

export async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    return payload as unknown as Session;
  } catch {
    return null;
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

/**
 * Strong one-time password for operator→driver handover.
 * Unambiguous alphabet (no 0/O, 1/l/I) so it can be read aloud or copied
 * from a printed slip. Returned to the operator exactly once at creation /
 * reset; only its scrypt hash is stored.
 */
export function generateTemporaryPassword(length = 14): string {
  const alphabet =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  let out = "";
  while (out.length < length) {
    const bytes = randomBytes(64);
    for (const b of bytes) {
      // Rejection sampling: 224 is the largest multiple of 56 <= 256,
      // so b % 56 is unbiased for accepted bytes.
      if (b >= 224) continue;
      out += alphabet[b % alphabet.length];
      if (out.length >= length) break;
    }
  }
  return out;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [algo, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const a = scryptSync(password, salt, 64);
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

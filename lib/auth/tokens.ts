import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "twiggy_session";

/** 30 days, in seconds. */
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Eval and MCP tokens live 24 hours. */
export const EVAL_TOKEN_TTL_SECONDS = 24 * 60 * 60;

/** Opaque random token: 32 bytes, base64url (43 chars). */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Tokens are stored as SHA-256 hex only. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

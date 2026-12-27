import { and, eq, gt } from "drizzle-orm";
import { hashToken } from "../auth/tokens";
import type { CommerceProfile } from "../commerce/types";
import type { Db } from "../db/client";
import { apiTokens, profiles } from "../db/schema";

export type McpAuth = {
  userId: string;
  tokenId: string;
  profile: CommerceProfile;
};

/** "Bearer <token>" (case-insensitive scheme) → token, else null. */
export function extractBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * Look up a bearer token by SHA-256 hash in api_tokens (must not be expired),
 * then load the user's profile. Returns null for any bad, expired, or unknown token.
 */
export async function authenticateBearer(
  db: Db,
  header: string | null | undefined,
  now: Date = new Date(),
): Promise<McpAuth | null> {
  const token = extractBearerToken(header);
  if (!token) return null;

  const tokenRows = await db
    .select({ userId: apiTokens.userId, tokenId: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, hashToken(token)), gt(apiTokens.expiresAt, now)))
    .limit(1);
  const tokenRow = tokenRows[0];
  if (!tokenRow) return null;

  const profileRows = await db
    .select({
      city: profiles.city,
      lat: profiles.lat,
      lng: profiles.lng,
      diet: profiles.diet,
      allergens: profiles.allergens,
      addressLine: profiles.addressLine,
      defaultBudget: profiles.defaultBudget,
    })
    .from(profiles)
    .where(eq(profiles.userId, tokenRow.userId))
    .limit(1);
  const profile = profileRows[0];
  if (!profile) return null;

  return {
    userId: tokenRow.userId,
    tokenId: tokenRow.tokenId,
    profile: {
      diet: profile.diet,
      allergens: profile.allergens,
      city: profile.city,
      lat: profile.lat,
      lng: profile.lng,
      addressLine: profile.addressLine,
      defaultBudget: profile.defaultBudget,
    },
  };
}

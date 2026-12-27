import type { ProfileLike } from "../guardrails";

/**
 * The profile used by commerce rules. It is the server profile plus any extra
 * allergens or stricter diet from the current conversation (see PLAN §7).
 */
export type CommerceProfile = ProfileLike & {
  city?: string;
  lat?: number;
  lng?: number;
  addressLine?: string | null;
  defaultBudget?: number;
};

export type ServiceFailure = {
  ok: false;
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

export type ServiceResult<T extends object> = ({ ok: true } & T) | ServiceFailure;

export function ok<T extends object>(data: T): { ok: true } & T {
  return { ok: true, ...data } as { ok: true } & T;
}

export function fail(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): ServiceFailure {
  return details ? { ok: false, code, message, details } : { ok: false, code, message };
}

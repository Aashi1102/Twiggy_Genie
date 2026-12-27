import type { Diet } from "../guardrails";

export type PublicUser = {
  id: string;
  email: string;
  createdAt: Date;
};

export type PublicProfile = {
  name: string | null;
  addressLine: string | null;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  defaultBudget: number;
};

export type AuthPayload = {
  user: PublicUser;
  profile: PublicProfile;
};

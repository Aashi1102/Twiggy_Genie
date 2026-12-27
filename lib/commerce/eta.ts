import { cityCentre, findCity, type LatLng } from "./cities";
import type { CommerceProfile } from "./types";

/** Average two-wheeler speed in Indian city traffic, in km/h. One constant for the whole app. */
export const TRAVEL_SPEED_KMH = 24;

/** Minutes for pick-up and hand-off at the restaurant and the door. */
export const HANDOFF_MINUTES = 3;

const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function travelMinutesKm(km: number): number {
  return Math.ceil((km / TRAVEL_SPEED_KMH) * 60);
}

/** PLAN §4: eta = prep_minutes + travel time from restaurant to user + 3 min handoff. */
export function etaMinutes(prepMinutes: number, from: LatLng, to: LatLng): number {
  return prepMinutes + travelMinutesKm(haversineKm(from, to)) + HANDOFF_MINUTES;
}

/**
 * User location: profile lat/lng when present, else the profile city centre,
 * else the restaurant's city centre.
 */
export function profileLocation(
  profile: Pick<CommerceProfile, "lat" | "lng" | "city">,
  fallbackCity?: string | null,
): LatLng {
  if (
    typeof profile.lat === "number" &&
    Number.isFinite(profile.lat) &&
    typeof profile.lng === "number" &&
    Number.isFinite(profile.lng)
  ) {
    return { lat: profile.lat, lng: profile.lng };
  }
  const city = findCity(profile.city) ?? findCity(fallbackCity) ?? "Bengaluru";
  return cityCentre(city);
}

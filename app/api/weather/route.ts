import { apiError, json, withApiErrors } from "../../../lib/api/http";
import { getAuth } from "../../../lib/auth/session";
import { findCity } from "../../../lib/commerce/cities";
import { emojiForWeatherCode, fetchWeatherForCity } from "../../../lib/weather";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current weather for the logged-in user's profile city (Open-Meteo, no key). */
export async function GET(): Promise<Response> {
  return withApiErrors(async () => {
    const auth = await getAuth();
    if (!auth) return apiError(401, "unauthorized", "Log in first.");

    const city = findCity(auth.profile.city);
    if (!city) return apiError(404, "unknown_city", "The profile city is not supported.");

    const report = await fetchWeatherForCity(city);
    if (!report) return apiError(502, "weather_unavailable", "Weather is not available now.");

    return json({
      ok: true,
      weather: {
        ...report,
        emoji: emojiForWeatherCode(report.weatherCode),
        source: "Open-Meteo",
      },
    });
  });
}

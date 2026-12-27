import { cityCentre, type City } from "./commerce/cities";

/** Current weather for a city centre from Open-Meteo (free, no API key). */
export type WeatherMood = "hot" | "cool" | "mild";

export type WeatherPick = { emoji: string; text: string };

export type WeatherReport = {
  city: City;
  temperatureC: number;
  weatherCode: number;
  condition: string;
  mood: WeatherMood;
  line: string;
  pick: WeatherPick | null;
};

const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const FETCH_TIMEOUT_MS = 4000;
const CACHE_SECONDS = 600;

// WMO weather interpretation codes used by Open-Meteo.
const WMO_CONDITIONS: Record<number, string> = {
  0: "clear sky",
  1: "mostly clear",
  2: "partly cloudy",
  3: "overcast",
  45: "fog",
  48: "fog",
  51: "light drizzle",
  53: "drizzle",
  55: "drizzle",
  56: "freezing drizzle",
  57: "freezing drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "freezing rain",
  67: "freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow grains",
  80: "light showers",
  81: "showers",
  82: "heavy showers",
  85: "snow showers",
  86: "snow showers",
  95: "thunderstorm",
  96: "thunderstorm with hail",
  99: "thunderstorm with hail",
};

export function conditionForWeatherCode(code: number): string {
  return WMO_CONDITIONS[code] ?? "mixed weather";
}

export function emojiForWeatherCode(code: number): string {
  if (code === 0 || code === 1) return "☀️";
  if (code === 2) return "⛅";
  if (code === 3) return "☁️";
  if (code === 45 || code === 48) return "🌫️";
  if (code >= 51 && code <= 57) return "🌦️";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "🌧️";
  if (code >= 71 && code <= 77) return "❄️";
  if (code >= 85 && code <= 86) return "❄️";
  if (code >= 95) return "⛈️";
  return "🌤️";
}

/** 30 °C and above is hot (suggest cool food); 20 °C and below is cool (suggest hot food). */
export function weatherMoodForTemp(temperatureC: number): WeatherMood {
  if (temperatureC >= 30) return "hot";
  if (temperatureC <= 20) return "cool";
  return "mild";
}

export function buildWeatherReport(
  city: City,
  temperatureC: number,
  weatherCode: number,
): WeatherReport {
  const mood = weatherMoodForTemp(temperatureC);
  const temp = Math.round(temperatureC);
  const condition = conditionForWeatherCode(weatherCode);
  const advice =
    mood === "hot"
      ? "hot outside, so try something cool"
      : mood === "cool"
        ? "cool outside, so try something hot"
        : "pleasant weather, so anything goes";
  const pick: WeatherPick | null =
    mood === "hot"
      ? { emoji: "🍨", text: "Something cool — a sweet dessert or snack" }
      : mood === "cool"
        ? { emoji: "🍲", text: "Something hot — a curry, dal, or sambar" }
        : null;

  return {
    city,
    temperatureC: temp,
    weatherCode,
    condition,
    mood,
    line: `${temp}°C in ${city} · ${condition} — ${advice}.`,
    pick,
  };
}

/**
 * Fetch current weather for a city centre. Returns null when Open-Meteo fails
 * (timeout, bad payload, non-200). Callers hide the weather line on null.
 */
export async function fetchWeatherForCity(city: City): Promise<WeatherReport | null> {
  const { lat, lng } = cityCentre(city);
  const url = new URL(OPEN_METEO_URL);
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lng));
  url.searchParams.set("current", "temperature_2m,weather_code");
  url.searchParams.set("timezone", "auto");

  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      next: { revalidate: CACHE_SECONDS },
    } as RequestInit & { next: { revalidate: number } });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      current?: { temperature_2m?: unknown; weather_code?: unknown };
    };
    const temperature = data?.current?.temperature_2m;
    const code = data?.current?.weather_code;
    if (typeof temperature !== "number" || !Number.isFinite(temperature)) return null;
    if (typeof code !== "number" || !Number.isFinite(code)) return null;
    return buildWeatherReport(city, temperature, code);
  } catch {
    return null;
  }
}

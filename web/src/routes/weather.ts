import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";

export const weatherRoutes = new Hono();

weatherRoutes.use("*", authMiddleware);

// GET /api/weather?zip=XXXXX - proxy weather data from open-meteo
weatherRoutes.get("/", async (c) => {
  const zip = c.req.query("zip");

  if (!zip) {
    return c.json({ error: "zip query parameter is required" }, 400);
  }

  try {
    // Step 1: Geocode the zip code using open-meteo geocoding API
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(zip)}&count=1&language=en&format=json`
    );
    const geoData = await geoRes.json();

    if (!geoData.results || geoData.results.length === 0) {
      return c.json({ error: "Could not geocode zip code" }, 404);
    }

    const { latitude, longitude } = geoData.results[0];

    // Step 2: Fetch weather from open-meteo forecast API
    const weatherRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,wind_speed_10m&temperature_unit=fahrenheit`
    );
    const weatherData = await weatherRes.json();

    return c.json(weatherData);
  } catch (err: any) {
    console.error("Weather API error:", err);
    return c.json({ error: "Failed to fetch weather data" }, 500);
  }
});

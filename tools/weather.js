export const GET_MARINE_CONDITIONS = {
  type: "function",
  name: "get_marine_conditions",
  description: "Looks up modeled current wave height, wave period, and sea-surface temperature near public offshore coordinates for ocean education.",
  parameters: {
    type: "object",
    properties: {
      latitude: { type: "number", minimum: -90, maximum: 90 },
      longitude: { type: "number", minimum: -180, maximum: 180 },
    },
    required: ["latitude", "longitude"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

const variables = ["wave_height", "wave_period", "sea_surface_temperature"];

export async function getMarineConditions({ latitude, longitude }) {
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    return { error: { message: "Valid offshore latitude and longitude are required." } };
  }

  const url = new URL("https://marine-api.open-meteo.com/v1/marine");
  url.search = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current: variables.join(","),
    timezone: "GMT",
    cell_selection: "sea",
  });
  const response = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: "error" });
  if (!response.ok) throw new Error("Open-Meteo lookup failed");
  const data = await response.json();
  const conditions = Object.fromEntries(variables
    .filter((key) => Number.isFinite(data.current?.[key]))
    .map((key) => [key, { value: data.current[key], unit: data.current_units?.[key] }]));
  if (!Object.keys(conditions).length) {
    return { error: { message: "No marine model values were available for those coordinates." } };
  }
  return {
    source: "Open-Meteo Marine Weather API",
    model_time_utc: data.current.time,
    model_grid: { latitude: data.latitude, longitude: data.longitude },
    conditions,
  };
}

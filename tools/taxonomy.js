export const LOOKUP_MARINE_TAXON = {
  type: "function",
  name: "lookup_marine_taxon",
  description: "Checks an exact scientific name in the World Register of Marine Species, including synonyms and accepted names.",
  parameters: {
    type: "object",
    properties: { scientific_name: { type: "string", maxLength: 100 } },
    required: ["scientific_name"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

export async function lookupMarineTaxon({ scientific_name: name }) {
  const scientificName = typeof name === "string" ? name.trim() : "";
  if (!/^[\p{L}][\p{L} .×'()-]{0,99}$/u.test(scientificName)) {
    return { error: { message: "Please provide a scientific name, such as Octopus vulgaris." } };
  }

  const url = new URL("https://www.marinespecies.org/rest/AphiaRecordsByName/" + encodeURIComponent(scientificName));
  url.search = new URLSearchParams({ like: "false", marine_only: "true" });
  const response = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: "error" });
  const source = "World Register of Marine Species";
  if (response.status === 204) return { source, matches: [] };
  if (!response.ok) throw new Error("WoRMS lookup failed");
  const records = await response.json();
  if (!Array.isArray(records)) throw new Error("Unexpected WoRMS response");

  return {
    source,
    matches: records.slice(0, 5).map((record) => ({
      scientific_name: record.scientificname,
      accepted_name: record.valid_name,
      rank: record.rank,
      status: record.status,
      aphia_id: record.AphiaID,
    })),
  };
}

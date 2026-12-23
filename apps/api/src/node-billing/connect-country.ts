import { BillingError } from "./errors.js";
export type CreatorCountry = "US" | "CA";

export function creatorCountry(input: unknown): CreatorCountry {
  if (input !== "US" && input !== "CA")
    throw new BillingError(
      "creator_country_required",
      "Select United States or Canada for the new recipient account.",
      400,
    );
  return input;
}

export function creatorCountryDefaults(input: unknown) {
  const country = creatorCountry(input);
  return {
    country: country.toLowerCase(),
    currency: country === "CA" ? "cad" : "usd",
    locales: [country === "CA" ? "en-CA" : "en-US"],
  };
}

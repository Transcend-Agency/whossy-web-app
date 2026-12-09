import { countries } from "@/constants";

/**
 * Where someone lives is saved as a two-letter country code
 * (users/{uid}.country_of_residence), so web and mobile match it exactly even
 * though their country lists word some names differently. This turns it back
 * into a name for display.
 */
export function countryNameForCode(code: string | null | undefined): string | null {
	if (!code) return null;
	return countries.find((c) => c.code === code.toUpperCase())?.name ?? code;
}

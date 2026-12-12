import { countries } from "@/constants";
import STATES from "@/data/states.json";

/**
 * Where someone lives is saved as a two-letter country code
 * (users/{uid}.country_of_residence) and, for countries that have states, a
 * state code from data/states.json (users/{uid}.state_of_residence). Codes,
 * not names, so web and mobile match exactly even though their country lists
 * word some names differently. The mobile app reads the same states file.
 */

export interface StateOption {
	code: string;
	name: string;
}

const statesByCountry = STATES as unknown as Record<string, [string, string][]>;

export function countryNameForCode(code: string | null | undefined): string | null {
	if (!code) return null;
	return countries.find((c) => c.code === code.toUpperCase())?.name ?? code;
}

/** The states of a country, sorted by name. Empty when it has none. */
export function statesFor(countryCode: string | null | undefined): StateOption[] {
	if (!countryCode) return [];
	return (statesByCountry[countryCode.toUpperCase()] ?? []).map(([code, name]) => ({ code, name }));
}

export function countryHasStates(countryCode: string | null | undefined): boolean {
	return statesFor(countryCode).length > 0;
}

export function stateName(countryCode: string | null | undefined, stateCode: string | null | undefined): string | null {
	if (!stateCode) return null;
	return statesFor(countryCode).find((s) => s.code === stateCode)?.name ?? null;
}

/**
 * The state picked automatically when a country has exactly one, otherwise
 * null (the person picks it).
 */
export function onlyStateOf(countryCode: string | null | undefined): string | null {
	const list = statesFor(countryCode);
	return list.length === 1 ? list[0].code : null;
}

/**
 * Whether where someone lives is fully set: a country, plus a state when that
 * country has states.
 */
export function isResidenceComplete(countryCode: string | null | undefined, stateCode: string | null | undefined): boolean {
	if (!countryCode?.trim()) return false;
	if (!countryHasStates(countryCode)) return true;
	return stateName(countryCode, stateCode) !== null;
}

/** "Lagos, Nigeria", or the country alone, or null when nothing is set. */
export function residenceLabel(countryCode: string | null | undefined, stateCode: string | null | undefined): string | null {
	const country = countryNameForCode(countryCode);
	if (!country) return null;
	const state = stateName(countryCode, stateCode);
	return state ? `${state}, ${country}` : country;
}

/**
 * Every distance in the app is shown in kilometres.
 *
 * The swipe deck's search radius is saved as `distance_km`. App versions
 * released before the switch read `distance` as whole miles and their
 * sliders stop at 100, so every save also writes that field, converted and
 * capped. Reads prefer `distance_km` and fall back to the old miles.
 * The mobile app follows the same rules (lib/common/utils/units.dart).
 */

const KM_PER_MILE = 1.609344;

/** Distance sliders go from 0 to this. */
export const MAX_DISTANCE_KM = 300;
/** The swipe deck's radius before anyone sets one (about the old 50 miles). */
export const DEFAULT_SEARCH_RADIUS_KM = 80;
/** Advanced Search's Distance starts here the first time it's opened. */
export const DEFAULT_ADVANCED_DISTANCE_KM = 50;

export function milesToKm(miles: number): number {
	return miles * KM_PER_MILE;
}

export function kmToMiles(km: number): number {
	return km / KM_PER_MILE;
}

/** A slider value as saved: whole km, at least 1 (0 reads "Under 1 km"). */
export function savedKm(sliderValue: number): number {
	return Math.min(MAX_DISTANCE_KM, Math.max(1, Math.round(sliderValue)));
}

/** "Under 1 km", "1 km", "80 km". */
export function kmLabel(km: number): string {
	return km < 1 ? "Under 1 km" : `${Math.round(km)} km`;
}

/** Advanced Search's Distance: "Under 1 km", "Within 50 km". */
export function withinLabel(km: number): string {
	return km < 1 ? "Under 1 km" : `Within ${Math.round(km)} km`;
}

/** "3.2 km" for someone's distance away. */
export function distanceAwayLabel(km: number): string {
	return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

/** The fields to save for a swipe-deck radius of `km`. */
export function radiusFields(km: number): { distance_km: number; distance: number } {
	const distance_km = savedKm(km);
	const miles = Math.min(100, Math.max(1, Math.round(kmToMiles(distance_km))));
	return { distance_km, distance: miles };
}

/** A saved radius in km, from `distance_km` or the old miles; null if neither is set. */
export function readRadiusKm(doc: { distance_km?: unknown; distance?: unknown } | null | undefined): number | null {
	if (!doc) return null;
	if (typeof doc.distance_km === "number" && doc.distance_km > 0) return doc.distance_km;
	if (typeof doc.distance === "number" && doc.distance > 0) return Math.round(milesToKm(doc.distance));
	return null;
}

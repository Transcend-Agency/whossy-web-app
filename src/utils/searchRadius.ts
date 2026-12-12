import { doc, getDoc } from "firebase/firestore";
import { db } from "@/firebase";
import { DEFAULT_SEARCH_RADIUS_KM, readRadiusKm } from "@/utils/units";
import { UserFilters } from "@/types/user";

/**
 * The viewer's saved search settings (filters/{uid}): Distance Radius and
 * the age filter, as set in Preferences. Null if they can't be read, in
 * which case callers fall back to no age filter and the default radius.
 */
export async function fetchUserFilters(uid: string): Promise<UserFilters | null> {
	try {
		const snap = await getDoc(doc(db, "filters", uid));
		return snap.exists() ? (snap.data() as UserFilters) : null;
	} catch (error) {
		console.error("Couldn't read the search settings, using the defaults:", error);
		return null;
	}
}

/**
 * The Distance Radius in km (see utils/units.ts for how it's saved).
 *
 * The same number is also copied onto the user document at onboarding, but
 * Preferences only updates filters/{uid}, so that copy goes stale the first
 * time someone changes it. `me` (the user document) is only used when
 * filters/{uid} has no radius.
 */
export function searchRadiusKm(filters: UserFilters | null, me?: { distance_km?: unknown; distance?: unknown } | null): number {
	return readRadiusKm(filters) ?? readRadiusKm(me) ?? DEFAULT_SEARCH_RADIUS_KM;
}

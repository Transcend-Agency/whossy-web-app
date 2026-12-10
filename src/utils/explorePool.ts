import { AgeRange, isInAgeRange } from "@/utils/ageFilter";
import { User } from "@/types/user";

/**
 * The Explore base pool: who can appear under any Explore filter. Every
 * filter is this pool plus one extra condition, and the mobile app applies
 * the same rules (explore_pool.dart), so one account sees the same people on
 * both. Spec: "Explore Filter Cleanup" in the Whossy vault.
 *
 *  1. Complete and visible: onboarded, approved, not banned, public search
 *     not switched off. A missing banned/public-search field is the default
 *     (not banned, visible).
 *  2. Not blocked either way, and not the viewer.
 *  3. The gender the viewer wants to meet (`meet`: 0 men, 1 women, 2 everyone).
 *  4. Mutual: they want to meet the viewer's gender. No `meet` counts as everyone.
 *  5. In the viewer's age range, when their age filter is on.
 */

export const MEET_MEN = 0;
export const MEET_WOMEN = 1;
export const MEET_EVERYONE = 2;

/** The `meet` value that means "wants to meet people of this gender". */
export function meetValueForGender(gender: string | null | undefined): number | null {
	if (gender === "Male") return MEET_MEN;
	if (gender === "Female") return MEET_WOMEN;
	return null;
}

/** The gender a `meet` value asks for, or null for everyone. */
export function genderForMeet(meet: number | null | undefined): string | null {
	if (meet === MEET_MEN) return "Male";
	if (meet === MEET_WOMEN) return "Female";
	return null;
}

/** Rule 1: complete and visible to others. */
export function isVisibleProfile(u: Partial<User>): boolean {
	return (
		u.has_completed_onboarding === true &&
		u.is_approved === true &&
		u.is_banned !== true &&
		u.user_settings?.public_search !== false
	);
}

/** Rule 3: the candidate is the gender the viewer wants to meet. */
export function viewerWantsCandidate(viewerMeet: number | null | undefined, candidateGender: string | null | undefined): boolean {
	const wanted = genderForMeet(viewerMeet);
	return wanted === null || candidateGender === wanted;
}

/** Rule 4: the candidate wants to meet the viewer's gender. */
export function candidateWantsViewer(candidateMeet: number | null | undefined, viewerGender: string | null | undefined): boolean {
	if (candidateMeet == null || candidateMeet === MEET_EVERYONE) return true;
	return candidateMeet === meetValueForGender(viewerGender);
}

export interface ExploreViewer {
	uid: string;
	gender?: string | null;
	meet?: number | null;
}

/** All five rules for one candidate profile. */
export function inExplorePool(
	viewer: ExploreViewer,
	candidate: Partial<User>,
	hiddenIds: readonly string[],
	ageRange: AgeRange | null,
	now: Date = new Date()
): boolean {
	if (!candidate.uid || candidate.uid === viewer.uid) return false;
	if (hiddenIds.includes(candidate.uid)) return false;
	if (candidate.blockedIds?.includes(viewer.uid)) return false;
	if (!isVisibleProfile(candidate)) return false;
	if (!viewerWantsCandidate(viewer.meet, candidate.gender)) return false;
	if (!candidateWantsViewer(candidate.meet, viewer.gender)) return false;
	if (ageRange && !isInAgeRange(candidate.date_of_birth, ageRange, now)) return false;
	return true;
}

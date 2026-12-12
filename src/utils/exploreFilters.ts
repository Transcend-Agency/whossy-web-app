import { User } from "@/types/user";
import { distanceInKm, LatLng } from "@/utils/distance";
import { MAX_DISTANCE_KM } from "@/utils/units";
import { AgeRange } from "@/utils/ageFilter";
import { ExploreViewer, MEET_EVERYONE, MEET_MEN, MEET_WOMEN, inExplorePool } from "@/utils/explorePool";

/**
 * What each Explore filter shows. Every filter is the Discover list (the
 * base pool in explorePool.ts) plus one condition. The mobile app has the same
 * rules in explore_rules.dart, so one account sees the same people, in the
 * same order, on both. Spec: "Explore Filter Cleanup" in the Whossy vault.
 */

export const EXPLORE_FILTERS = {
	discover: "Discover",
	similar: "Similar interest",
	online: "Online",
	newMembers: "New members",
	popular: "Popular in my area",
	sameIntent: "Wants the same as you",
	outside: "Outside my country",
	advanced: "Advanced Search",
} as const;

export type ExploreFilterLabel = (typeof EXPLORE_FILTERS)[keyof typeof EXPLORE_FILTERS];

/** Why a filter can't show anyone until the viewer adds something. */
export type ExploreEmptyReason = "no-interests" | "no-preference" | "no-residence" | "no-location" | null;

/** Everything about the viewer the filters need. */
export interface ExploreContext extends ExploreViewer {
	interests: string[];
	preference: number | null;
	countryOfResidence: string | null;
	/** Where the viewer is, from their saved location; null if they never shared it. */
	location: LatLng | null;
	ageRange: AgeRange | null;
	hiddenIds: string[];
}

/** Advanced Search's own options. null means "Any". */
export interface AdvancedOptions {
	/** "Same as my profile" when null; otherwise only Advanced Search uses it. */
	gender: "Male" | "Female" | "Everyone" | null;
	relationship_preference: number | null;
	/** Two-letter code of the country they live in. */
	country_code: string | null;
	/** State code (data/states.json) within country_code; only used with a country. */
	state_code: string | null;
	/** Only people within this many km of the viewer, nearest first. */
	distance_km: number | null;
	smoke: number | null;
	drink: number | null;
	religion: number | null;
}

export const NO_ADVANCED_OPTIONS: AdvancedOptions = {
	gender: null,
	relationship_preference: null,
	country_code: null,
	state_code: null,
	distance_km: null,
	smoke: null,
	drink: null,
	religion: null,
};

const intOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const textOrNull = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const kmOrNull = (v: unknown): number | null => {
	const n = intOrNull(v);
	return n !== null && n >= 1 && n <= MAX_DISTANCE_KM ? n : null;
};

/**
 * Reads advancedSearchPreferences/{uid}. Older mobile builds saved gender as
 * `meet` (0 men, 1 women, 2 everyone) and relationship preference as
 * `preference`; those are read when the shared field is missing. Old mobile
 * "Everyone" was its default, so it reads as "same as my profile".
 */
export function readAdvancedOptions(doc: Record<string, unknown> | null | undefined): AdvancedOptions {
	const d = doc ?? {};
	let gender: AdvancedOptions["gender"] = null;
	if (d.gender === "Male" || d.gender === "Female" || d.gender === "Everyone") gender = d.gender;
	else if (d.meet === MEET_MEN) gender = "Male";
	else if (d.meet === MEET_WOMEN) gender = "Female";
	return {
		gender,
		relationship_preference: intOrNull(d.relationship_preference) ?? intOrNull(d.preference),
		// The old `country` field held a country name from a different list on
		// each app; it isn't read. People pick their country again.
		country_code: textOrNull(d.country_code),
		// A state means nothing without its country.
		state_code: textOrNull(d.country_code) ? textOrNull(d.state_code) : null,
		distance_km: kmOrNull(d.distance_km),
		smoke: intOrNull(d.smoke),
		drink: intOrNull(d.drink),
		religion: intOrNull(d.religion),
	};
}

export function hasAdvancedOptions(o: AdvancedOptions): boolean {
	return Object.values(o).some((v) => v !== null);
}

export function sharedInterestCount(mine: readonly string[], theirs: readonly string[] | null | undefined): number {
	if (!theirs?.length || !mine.length) return 0;
	const set = new Set(mine);
	return theirs.filter((i) => set.has(i)).length;
}

/** Where they live: a two-letter country code. */
const residenceOf = (u: Partial<User>): string | null => textOrNull((u as { country_of_residence?: unknown }).country_of_residence);
const stateOf = (u: Partial<User>): string | null => textOrNull((u as { state_of_residence?: unknown }).state_of_residence);

/** Km from the viewer to `candidate`, or null when either has no location. */
export function distanceFromViewer(ctx: Pick<ExploreContext, "location">, candidate: Partial<User>): number | null {
	if (!ctx.location || typeof candidate.latitude !== "number" || typeof candidate.longitude !== "number") return null;
	return distanceInKm(ctx.location, [candidate.latitude, candidate.longitude]);
}

/** Advanced Search's gender choice, as a `meet` value for the base pool. */
function advancedMeet(ctx: ExploreContext, o: AdvancedOptions): number | null | undefined {
	if (o.gender === "Male") return MEET_MEN;
	if (o.gender === "Female") return MEET_WOMEN;
	if (o.gender === "Everyone") return MEET_EVERYONE;
	return ctx.meet;
}

/** Whether `candidate` shows under `filter`. */
export function matchesFilter(
	filter: ExploreFilterLabel,
	ctx: ExploreContext,
	candidate: Partial<User>,
	advanced: AdvancedOptions = NO_ADVANCED_OPTIONS,
	now: Date = new Date()
): boolean {
	if (filter === EXPLORE_FILTERS.advanced) {
		const viewer = { ...ctx, meet: advancedMeet(ctx, advanced) };
		if (!inExplorePool(viewer, candidate, ctx.hiddenIds, ctx.ageRange, now)) return false;
		if (advanced.relationship_preference !== null && candidate.preference !== advanced.relationship_preference) return false;
		if (advanced.country_code !== null && residenceOf(candidate) !== advanced.country_code) return false;
		if (advanced.country_code !== null && advanced.state_code !== null && stateOf(candidate) !== advanced.state_code) return false;
		if (advanced.distance_km !== null) {
			const km = distanceFromViewer(ctx, candidate);
			if (km === null || km > advanced.distance_km) return false;
		}
		if (advanced.smoke !== null && (candidate as { smoke?: unknown }).smoke !== advanced.smoke) return false;
		if (advanced.drink !== null && (candidate as { drink?: unknown }).drink !== advanced.drink) return false;
		if (advanced.religion !== null && candidate.religion !== advanced.religion) return false;
		return true;
	}

	if (!inExplorePool(ctx, candidate, ctx.hiddenIds, ctx.ageRange, now)) return false;

	switch (filter) {
		case EXPLORE_FILTERS.similar:
			return sharedInterestCount(ctx.interests, candidate.interests) > 0;
		case EXPLORE_FILTERS.sameIntent:
			return ctx.preference !== null && candidate.preference === ctx.preference;
		case EXPLORE_FILTERS.outside: {
			const theirs = residenceOf(candidate);
			return ctx.countryOfResidence !== null && theirs !== null && theirs !== ctx.countryOfResidence;
		}
		default:
			return true;
	}
}

/** What the viewer has to add before `filter` can show anyone, if anything. */
export function emptyReasonFor(filter: ExploreFilterLabel, ctx: ExploreContext, advanced: AdvancedOptions = NO_ADVANCED_OPTIONS): ExploreEmptyReason {
	if (filter === EXPLORE_FILTERS.advanced && advanced.distance_km !== null && ctx.location === null) return "no-location";
	if (filter === EXPLORE_FILTERS.similar && ctx.interests.length === 0) return "no-interests";
	if (filter === EXPLORE_FILTERS.sameIntent && ctx.preference === null) return "no-preference";
	if (filter === EXPLORE_FILTERS.outside && ctx.countryOfResidence === null) return "no-residence";
	return null;
}

/**
 * Similar interest: most shared interests first. The input is newest first,
 * and the sort is stable, so people with the same count stay newest first.
 */
export function sortBySharedInterests<T extends Partial<User>>(ctx: ExploreContext, people: T[]): T[] {
	return people
		.map((p, i) => ({ p, i, n: sharedInterestCount(ctx.interests, p.interests) }))
		.sort((a, b) => b.n - a.n || a.i - b.i)
		.map((x) => x.p);
}

/** Advanced Search with Distance: nearest first, then newest first. */
export function sortNearestFirst<T extends Partial<User>>(ctx: ExploreContext, people: T[]): T[] {
	const time = (p: T) => {
		const c = p.created_at as { toMillis?: () => number } | Date | null | undefined;
		if (c instanceof Date) return c.getTime();
		return typeof c?.toMillis === "function" ? c.toMillis() : 0;
	};
	return people
		.map((p) => ({ p, km: distanceFromViewer(ctx, p) ?? Infinity, t: time(p) }))
		.sort((a, b) => a.km - b.km || b.t - a.t)
		.map((x) => x.p);
}

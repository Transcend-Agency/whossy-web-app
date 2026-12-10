import { describe, expect, it } from "vitest";
import { Timestamp } from "firebase/firestore";
import { User } from "@/types/user";
import {
	EXPLORE_FILTERS as F,
	ExploreContext,
	NO_ADVANCED_OPTIONS,
	emptyReasonFor,
	matchesFilter,
	readAdvancedOptions,
	sharedInterestCount,
	sortBySharedInterests,
} from "./exploreFilters";

const now = new Date(2026, 5, 15);
const bornAged = (age: number) => Timestamp.fromDate(new Date(2026 - age, 0, 1));

// A man who wants to meet women.
const ctx: ExploreContext = {
	uid: "me",
	gender: "Male",
	meet: 1,
	interests: ["Art", "Chess", "Cooking"],
	preference: 2,
	countryOfResidence: "NG",
	ageRange: null,
	hiddenIds: [],
};

const woman = (extra: Partial<User> & Record<string, unknown> = {}): Partial<User> => ({
	uid: "w",
	has_completed_onboarding: true,
	is_approved: true,
	gender: "Female",
	meet: 0,
	date_of_birth: bornAged(30),
	...extra,
});

describe("Similar interest", () => {
	it("needs at least one shared interest", () => {
		expect(matchesFilter(F.similar, ctx, woman({ interests: ["Chess"] }), NO_ADVANCED_OPTIONS, now)).toBe(true);
		expect(matchesFilter(F.similar, ctx, woman({ interests: ["Art galleries"] }), NO_ADVANCED_OPTIONS, now)).toBe(false);
		expect(matchesFilter(F.similar, ctx, woman(), NO_ADVANCED_OPTIONS, now)).toBe(false);
	});

	it("works with any number of interests", () => {
		const many = Array.from({ length: 150 }, (_, i) => `Interest ${i}`).concat("Cooking");
		expect(sharedInterestCount(many, ["Cooking"])).toBe(1);
	});

	it("sorts most shared first, keeping newest first on ties", () => {
		const a = woman({ uid: "a", interests: ["Art"] });
		const b = woman({ uid: "b", interests: ["Art", "Chess"] });
		const c = woman({ uid: "c", interests: ["Chess"] });
		expect(sortBySharedInterests(ctx, [a, b, c]).map((p) => p.uid)).toEqual(["b", "a", "c"]);
	});

	it("asks for interests when the viewer has none", () => {
		expect(emptyReasonFor(F.similar, { ...ctx, interests: [] })).toBe("no-interests");
	});
});

describe("Wants the same as you", () => {
	it("matches the viewer's relationship preference", () => {
		expect(matchesFilter(F.sameIntent, ctx, woman({ preference: 2 }), NO_ADVANCED_OPTIONS, now)).toBe(true);
		expect(matchesFilter(F.sameIntent, ctx, woman({ preference: 0 }), NO_ADVANCED_OPTIONS, now)).toBe(false);
		expect(emptyReasonFor(F.sameIntent, { ...ctx, preference: null })).toBe("no-preference");
	});
});

describe("Outside my country", () => {
	it("uses where people live and leaves out people who haven't said", () => {
		expect(matchesFilter(F.outside, ctx, woman({ country_of_residence: "KE" }), NO_ADVANCED_OPTIONS, now)).toBe(true);
		expect(matchesFilter(F.outside, ctx, woman({ country_of_residence: "NG" }), NO_ADVANCED_OPTIONS, now)).toBe(false);
		expect(matchesFilter(F.outside, ctx, woman({ country_of_origin: "Kenya" }), NO_ADVANCED_OPTIONS, now)).toBe(false);
		expect(emptyReasonFor(F.outside, { ...ctx, countryOfResidence: null })).toBe("no-residence");
	});
});

describe("Every filter keeps the Discover rules", () => {
	it("drops a woman who only wants women, whatever the filter", () => {
		const notMutual = woman({ meet: 1, interests: ["Art"], preference: 2 });
		for (const f of [F.discover, F.similar, F.sameIntent, F.online]) {
			expect(matchesFilter(f, ctx, notMutual, NO_ADVANCED_OPTIONS, now)).toBe(false);
		}
	});
});

describe("Advanced Search", () => {
	it("reads the shared fields, falling back to older mobile names", () => {
		expect(readAdvancedOptions({ meet: 1, preference: 2, smoke: 4 })).toMatchObject({ gender: "Female", relationship_preference: 2, smoke: 4 });
		expect(readAdvancedOptions({ meet: 2 }).gender).toBeNull();
		expect(readAdvancedOptions({ gender: "Everyone", relationship_preference: 0 })).toMatchObject({ gender: "Everyone", relationship_preference: 0 });
		expect(readAdvancedOptions(null)).toEqual(NO_ADVANCED_OPTIONS);
	});

	it("gender can be wider than the profile, but stays mutual", () => {
		const everyone = { ...NO_ADVANCED_OPTIONS, gender: "Everyone" as const };
		const manWhoWantsMen = woman({ gender: "Male", meet: 0 });
		const manWhoWantsWomen = woman({ gender: "Male", meet: 1 });
		expect(matchesFilter(F.advanced, ctx, manWhoWantsMen, NO_ADVANCED_OPTIONS, now)).toBe(false);
		expect(matchesFilter(F.advanced, ctx, manWhoWantsMen, everyone, now)).toBe(true);
		expect(matchesFilter(F.advanced, ctx, manWhoWantsWomen, everyone, now)).toBe(false);
	});

	it("applies each option, with 0 counting as a real choice", () => {
		const o = { ...NO_ADVANCED_OPTIONS, relationship_preference: 0, country_code: "KE", smoke: 4, drink: 1, religion: 0 };
		const fits = woman({ preference: 0, country_of_residence: "KE", smoke: 4, drink: 1, religion: 0 });
		expect(matchesFilter(F.advanced, ctx, fits, o, now)).toBe(true);
		for (const miss of [{ preference: 1 }, { country_of_residence: "GH" }, { smoke: 0 }, { drink: 0 }, { religion: 1 }]) {
			expect(matchesFilter(F.advanced, ctx, { ...fits, ...miss }, o, now)).toBe(false);
		}
	});
});

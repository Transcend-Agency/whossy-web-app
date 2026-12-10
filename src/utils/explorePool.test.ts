import { describe, expect, it } from "vitest";
import { Timestamp } from "firebase/firestore";
import { User } from "@/types/user";
import {
	candidateWantsViewer,
	inExplorePool,
	isVisibleProfile,
	meetValueForGender,
	viewerWantsCandidate,
} from "./explorePool";

const now = new Date(2026, 5, 15);
const bornAged = (age: number) => Timestamp.fromDate(new Date(2026 - age, 0, 1));

const visible = (extra: Partial<User> = {}): Partial<User> => ({
	uid: "them",
	has_completed_onboarding: true,
	is_approved: true,
	gender: "Female",
	meet: 2,
	date_of_birth: bornAged(30),
	...extra,
});

const man = { uid: "me", gender: "Male", meet: 1 }; // a man who wants to meet women

describe("isVisibleProfile", () => {
	it("needs onboarding and approval", () => {
		expect(isVisibleProfile(visible())).toBe(true);
		expect(isVisibleProfile(visible({ is_approved: false }))).toBe(false);
		expect(isVisibleProfile(visible({ is_approved: undefined }))).toBe(false);
		expect(isVisibleProfile(visible({ has_completed_onboarding: false }))).toBe(false);
	});

	it("treats missing banned/public-search fields as the defaults", () => {
		expect(isVisibleProfile(visible({ is_banned: undefined, user_settings: undefined }))).toBe(true);
		expect(isVisibleProfile(visible({ is_banned: true }))).toBe(false);
		expect(isVisibleProfile(visible({ user_settings: { public_search: false } as User["user_settings"] }))).toBe(false);
	});
});

describe("who wants to meet whom", () => {
	it("maps genders to meet values", () => {
		expect(meetValueForGender("Male")).toBe(0);
		expect(meetValueForGender("Female")).toBe(1);
		expect(meetValueForGender(undefined)).toBeNull();
	});

	it("the viewer's choice limits the candidate's gender", () => {
		expect(viewerWantsCandidate(0, "Male")).toBe(true);
		expect(viewerWantsCandidate(0, "Female")).toBe(false);
		expect(viewerWantsCandidate(1, "Female")).toBe(true);
		expect(viewerWantsCandidate(2, "Male")).toBe(true);
		expect(viewerWantsCandidate(undefined, "Female")).toBe(true);
	});

	it("the candidate must want the viewer's gender", () => {
		expect(candidateWantsViewer(0, "Male")).toBe(true);
		expect(candidateWantsViewer(1, "Male")).toBe(false);
		expect(candidateWantsViewer(2, "Male")).toBe(true);
		expect(candidateWantsViewer(undefined, "Male")).toBe(true);
	});
});

describe("inExplorePool", () => {
	it("keeps a mutual match", () => {
		expect(inExplorePool(man, visible({ meet: 0 }), [], null, now)).toBe(true);
	});

	it("drops a woman who only wants women", () => {
		expect(inExplorePool(man, visible({ meet: 1 }), [], null, now)).toBe(false);
	});

	it("drops men for a man who wants women", () => {
		expect(inExplorePool(man, visible({ gender: "Male", meet: 2 }), [], null, now)).toBe(false);
	});

	it("drops the viewer, hidden ids and people who blocked the viewer", () => {
		expect(inExplorePool(man, visible({ uid: "me" }), [], null, now)).toBe(false);
		expect(inExplorePool(man, visible(), ["them"], null, now)).toBe(false);
		expect(inExplorePool(man, visible({ blockedIds: ["me"] }), [], null, now)).toBe(false);
	});

	it("applies the age range only when the filter is on", () => {
		const older = visible({ date_of_birth: bornAged(45) });
		expect(inExplorePool(man, older, [], null, now)).toBe(true);
		expect(inExplorePool(man, older, [], { min: 20, max: 40 }, now)).toBe(false);
		expect(inExplorePool(man, visible(), [], { min: 20, max: 40 }, now)).toBe(true);
	});
});

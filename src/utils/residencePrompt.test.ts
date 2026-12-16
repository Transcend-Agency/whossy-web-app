import { describe, expect, it } from "vitest";
import { mustAddResidence } from "./residencePrompt";

const onboarded = { has_completed_onboarding: true };

describe("mustAddResidence", () => {
	it("asks people with no state, or no country", () => {
		expect(mustAddResidence({ ...onboarded, country_of_residence: "NG" })).toBe(true);
		expect(mustAddResidence({ ...onboarded })).toBe(true);
		expect(mustAddResidence({ ...onboarded, country_of_residence: "NG", state_of_residence: "XX" })).toBe(true);
	});

	it("never asks people whose state is set", () => {
		expect(mustAddResidence({ ...onboarded, country_of_residence: "NG", state_of_residence: "LA" })).toBe(false);
	});

	it("waits until onboarding is finished", () => {
		expect(mustAddResidence({ has_completed_onboarding: false, country_of_residence: "NG" })).toBe(false);
	});
});

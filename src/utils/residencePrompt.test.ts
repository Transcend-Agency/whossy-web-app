import { describe, expect, it } from "vitest";
import { RESIDENCE_PROMPT_SNOOZE_MS, residencePromptKey, shouldPromptForResidence } from "./residencePrompt";

const now = 1_800_000_000_000;
const onboarded = { has_completed_onboarding: true };

describe("shouldPromptForResidence", () => {
	it("asks people with no state, or no country", () => {
		expect(shouldPromptForResidence({ ...onboarded, country_of_residence: "NG" }, null, now)).toBe(true);
		expect(shouldPromptForResidence({ ...onboarded }, null, now)).toBe(true);
		expect(shouldPromptForResidence({ ...onboarded, country_of_residence: "NG", state_of_residence: "XX" }, null, now)).toBe(true);
	});

	it("never asks people whose state is set", () => {
		expect(shouldPromptForResidence({ ...onboarded, country_of_residence: "NG", state_of_residence: "LA" }, null, now)).toBe(false);
	});

	it("waits until onboarding is finished", () => {
		expect(shouldPromptForResidence({ has_completed_onboarding: false, country_of_residence: "NG" }, null, now)).toBe(false);
	});

	it("holds back after Later, then asks again", () => {
		const p = { ...onboarded, country_of_residence: "NG" };
		expect(shouldPromptForResidence(p, now + 1, now)).toBe(false);
		expect(shouldPromptForResidence(p, now - 1, now)).toBe(true);
		expect(RESIDENCE_PROMPT_SNOOZE_MS).toBe(3 * 24 * 60 * 60 * 1000);
	});

	it("uses the same device key as mobile", () => {
		expect(residencePromptKey("abc")).toBe("residence_prompt_snoozed_until_abc");
	});
});

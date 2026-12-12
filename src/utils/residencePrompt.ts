import { isResidenceComplete } from "./residence";

/** How long "Later" holds the where-you-live prompt back. */
export const RESIDENCE_PROMPT_SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;

/** Same key name as the mobile app's SharedPreferences entry. */
export const residencePromptKey = (uid: string) => `residence_prompt_snoozed_until_${uid}`;

/**
 * Whether to ask someone where they live: they've finished onboarding, where
 * they live isn't complete (no country, or no state for a country that has
 * states), and they haven't tapped "Later" in the last few days.
 */
export function shouldPromptForResidence(
	profile: { has_completed_onboarding?: boolean | null; country_of_residence?: string | null; state_of_residence?: string | null },
	snoozedUntil: number | null,
	now: number = Date.now()
): boolean {
	if (profile.has_completed_onboarding !== true) return false;
	if (isResidenceComplete(profile.country_of_residence, profile.state_of_residence)) return false;
	return !(snoozedUntil !== null && now < snoozedUntil);
}

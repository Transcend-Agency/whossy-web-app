import { isResidenceComplete } from "./residence";

/**
 * Whether someone has to say where they live before using the app: they've
 * finished onboarding, but where they live isn't complete (no country, or no
 * state for a country that has states).
 */
export function mustAddResidence(
	profile: { has_completed_onboarding?: boolean | null; country_of_residence?: string | null; state_of_residence?: string | null },
): boolean {
	return profile.has_completed_onboarding === true
		&& !isResidenceComplete(profile.country_of_residence, profile.state_of_residence);
}

import { describe, expect, it } from "vitest";
import WEB from "./states.json";
import FUNCTIONS from "../../functions/src/data/states.json";

// Cloud Functions keep their own copy so the new-member email can name the
// state. Update both when the list changes (the mobile app has a third copy
// in assets/data/states.json).
describe("states list", () => {
	it("is the same in the web app and Cloud Functions", () => {
		expect(FUNCTIONS).toEqual(WEB);
	});
});

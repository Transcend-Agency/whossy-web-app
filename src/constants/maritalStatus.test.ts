import { describe, expect, it } from "vitest";
import { marital_status, marital_status_search } from "./index";

describe("marital_status", () => {
	// Profiles store the position, and mobile's MaritalStatus enum uses the
	// same order: moving an option would change what people have saved.
	it("keeps its saved positions", () => {
		expect(marital_status).toEqual(["Single", "Taken", "Open", "Divorced", "Widowed", "Prefer not to say"]);
	});

	it("leaves Prefer not to say out of what you look for, keeping positions", () => {
		expect(marital_status_search).toEqual(["Single", "Taken", "Open", "Divorced", "Widowed"]);
	});
});

import { describe, expect, it } from "vitest";
import { marital_status } from "./index";

describe("marital_status", () => {
	// Profiles store the position, and mobile's MaritalStatus enum uses the
	// same order: moving an option would change what people have saved.
	it("keeps its saved positions", () => {
		expect(marital_status).toEqual(["Single", "Taken", "Open", "Divorced", "Widowed"]);
	});
});

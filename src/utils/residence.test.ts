import { describe, expect, it } from "vitest";
import { countryHasStates, isResidenceComplete, onlyStateOf, residenceLabel, stateName, statesFor } from "./residence";

describe("states list", () => {
	it("lists a country's states by name, with codes", () => {
		const ng = statesFor("NG");
		expect(ng).toHaveLength(37);
		expect(ng.find((s) => s.code === "LA")?.name).toBe("Lagos");
		expect(statesFor("ng")).toHaveLength(37);
		expect(statesFor("KE")).toHaveLength(47);
		expect(stateName("KE", "05")).toBe("Elgeyo-Marakwet");
	});

	it("knows countries without states", () => {
		expect(countryHasStates("NG")).toBe(true);
		// Every real country has at least one entry; an unknown code has none.
		expect(countryHasStates("ZZ")).toBe(false);
		expect(countryHasStates(null)).toBe(false);
		expect(statesFor("ZZ")).toEqual([]);
	});

	it("picks the only state automatically", () => {
		expect(onlyStateOf("VA")).toBe("01");
		expect(onlyStateOf("NG")).toBeNull();
		expect(onlyStateOf("AQ")).toBe("AQ");
		expect(onlyStateOf("ZZ")).toBeNull();
	});
});

describe("isResidenceComplete", () => {
	it("needs a country", () => {
		expect(isResidenceComplete(null, null)).toBe(false);
		expect(isResidenceComplete("", "LA")).toBe(false);
	});
	it("needs a valid state when the country has states", () => {
		expect(isResidenceComplete("NG", null)).toBe(false);
		expect(isResidenceComplete("NG", "XX")).toBe(false);
		expect(isResidenceComplete("NG", "LA")).toBe(true);
	});
	it("is complete with the country alone when it has no states", () => {
		expect(isResidenceComplete("ZZ", null)).toBe(true);
	});
});

describe("residenceLabel", () => {
	it("shows state and country", () => {
		expect(residenceLabel("NG", "LA")).toBe("Lagos, Nigeria");
	});
	it("falls back to the country, then to nothing", () => {
		expect(residenceLabel("NG", null)).toBe("Nigeria");
		expect(residenceLabel("NG", "XX")).toBe("Nigeria");
		expect(residenceLabel(null, "LA")).toBeNull();
	});
});

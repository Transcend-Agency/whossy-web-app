import { describe, expect, it } from "vitest";
import { distanceInKm } from "./distance";

describe("distanceInKm", () => {
	it("is 0 for identical coordinates", () => {
		expect(distanceInKm([6.5244, 3.3792], [6.5244, 3.3792])).toBe(0);
	});

	it("matches a known distance (Lagos to Abuja, ~520 km great-circle)", () => {
		const lagos: [number, number] = [6.5244, 3.3792];
		const abuja: [number, number] = [9.0765, 7.3986];
		expect(distanceInKm(lagos, abuja)).toBeGreaterThan(500);
		expect(distanceInKm(lagos, abuja)).toBeLessThan(555);
	});
});

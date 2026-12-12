import { describe, expect, it } from "vitest";
import { distanceAwayLabel, kmLabel, radiusFields, readRadiusKm, savedKm, withinLabel } from "./units";

describe("km sliders", () => {
	it("saves whole km between 1 and 300", () => {
		expect(savedKm(0)).toBe(1);
		expect(savedKm(2.4)).toBe(2);
		expect(savedKm(300)).toBe(300);
		expect(savedKm(500)).toBe(300);
	});
	it("labels the slider", () => {
		expect(kmLabel(0)).toBe("Under 1 km");
		expect(kmLabel(1)).toBe("1 km");
		expect(kmLabel(80)).toBe("80 km");
	});
	it("labels Advanced Search's distance", () => {
		expect(withinLabel(0)).toBe("Under 1 km");
		expect(withinLabel(50)).toBe("Within 50 km");
	});
	it("labels distances away", () => {
		expect(distanceAwayLabel(3.24)).toBe("3.2 km");
		expect(distanceAwayLabel(42.6)).toBe("43 km");
	});
});

describe("swipe-deck radius storage", () => {
	it("writes km plus whole miles, capped for older apps", () => {
		expect(radiusFields(80)).toEqual({ distance_km: 80, distance: 50 });
		expect(radiusFields(0)).toEqual({ distance_km: 1, distance: 1 });
		expect(radiusFields(300)).toEqual({ distance_km: 300, distance: 100 });
	});
	it("reads km first, then the old miles", () => {
		expect(readRadiusKm({ distance_km: 120, distance: 75 })).toBe(120);
		expect(readRadiusKm({ distance: 50 })).toBe(80);
		expect(readRadiusKm({ distance: 0 })).toBeNull();
		expect(readRadiusKm(null)).toBeNull();
	});
});

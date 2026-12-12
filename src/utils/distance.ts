import { distanceBetween } from "geofire-common";

export type LatLng = [number, number];

/** Kilometres between two points (geofire-common works in km). */
export function distanceInKm(a: LatLng, b: LatLng): number {
	return distanceBetween(a, b);
}

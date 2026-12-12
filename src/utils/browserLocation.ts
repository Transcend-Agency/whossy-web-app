import { doc, GeoPoint, setDoc } from "firebase/firestore";
import { geohashForLocation } from "geofire-common";
import { db } from "@/firebase";

/**
 * Asks the browser for the person's location and saves it on their profile
 * with the same fields the swipe page and the mobile app write. Rejects if
 * the browser can't or won't share it.
 */
export function saveBrowserLocation(uid: string): Promise<[number, number]> {
	return new Promise((resolve, reject) => {
		if (!navigator.geolocation) {
			reject(new Error("This browser can't share your location."));
			return;
		}
		navigator.geolocation.getCurrentPosition(
			async ({ coords: { latitude, longitude } }) => {
				try {
					const geopoint = new GeoPoint(latitude, longitude);
					const geohash = geohashForLocation([latitude, longitude]);
					await setDoc(doc(db, "users", uid), {
						location: geopoint,
						latitude,
						longitude,
						geohash,
						geography: { geohash, geopoint },
					}, { merge: true });
					resolve([latitude, longitude]);
				} catch (e) {
					reject(e);
				}
			},
			() => reject(new Error("Location is turned off for Whossy in this browser. Allow it in your browser's site settings, then try again.")),
			{ timeout: 15000 }
		);
	});
}

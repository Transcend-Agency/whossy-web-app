import {useCallback, useRef, useState} from "react";
import {collection, doc, getDoc, getDocs, limit, orderBy, query, Query, QueryDocumentSnapshot, startAfter, Timestamp, where} from "firebase/firestore";
import {db} from "@/firebase";
import {User} from "@/types/user.ts";
import useDashboardStore from "@/store/useDashboardStore.tsx";
import {useAuthStore} from "@/store/UserId.tsx";
import {RECENCY_WINDOW_MS} from "@/utils/presence.ts";
import {NEW_MEMBER_WINDOW_DAYS} from "@/constants";
import {fetchUserFilters, searchRadiusKm} from "@/utils/searchRadius.ts";
import {activeAgeRange} from "@/utils/ageFilter.ts";
import {fetchProfilesWithinRadius} from "@/utils/geoProfiles.ts";
import {fetchHiddenUserIds} from "@/utils/blocking";
import {
	AdvancedOptions,
	EXPLORE_FILTERS as F,
	ExploreContext,
	ExploreFilterLabel,
	emptyReasonFor,
	matchesFilter,
	readAdvancedOptions,
	sharedInterestCount,
	sortBySharedInterests,
	sortNearestFirst,
} from "@/utils/exploreFilters.ts";

/**
 * Explore's lists (spec: "Explore Filter Cleanup" in the Whossy vault).
 *
 * Profiles are read newest first in batches, using Firestore's automatic
 * single-field index on created_at, and each filter's rules
 * (utils/exploreFilters.ts) are checked in code. No filter needs a composite
 * index, so no combination of options can fail with a missing-index error,
 * and the mobile app reads and checks in the same way, giving the same people
 * in the same order.
 *
 * Similar interest, Online, Popular in my area and Advanced Search with a
 * Distance sort on something other than sign-up date, so they read their
 * whole candidate list first and page through it here.
 */
const PAGE_SIZE = 24;
const SCAN_BATCH = 150;
// Most profiles read for one page of a newest-first list.
const MAX_SCAN_PER_PAGE = 600;
// Most profiles read for a list that has to be sorted as a whole.
const MAX_FULL_SCAN = 3000;

interface ListState {
	filter: ExploreFilterLabel;
	ctx: ExploreContext;
	advanced: AdvancedOptions;
	// Newest-first lists: where the next read starts, and whether there's more.
	source: Query | null;
	cursor: QueryDocumentSnapshot | null;
	done: boolean;
	// People found but not shown yet.
	buffer: User[];
}

function useProfileFetcher() {
	const { user } = useAuthStore()
	const { profiles, blockedUsers, setBlockedUsers, setProfiles, selectedOption, setExploreDataLoading, setExploreError, setExploreEmptyReason, hasMoreProfiles, setHasMoreProfiles} = useDashboardStore()
	const listRef = useRef<ListState | null>(null);
	// Each new list gets a number, so a slow read for an old list can't
	// overwrite a newer one.
	const requestRef = useRef(0);
	const [loadingMoreProfiles, setLoadingMoreProfiles] = useState(false);

	const fetchBlockedUsers = useCallback(async () => {
		if (!user?.uid) return [];
		try {
			const blockedIds = await fetchHiddenUserIds(user.uid)
			setBlockedUsers(blockedIds);
			return blockedIds;
		} catch (error) {
			console.error("Error fetching blocked users:", error);
			return [];
		}
	}, [user?.uid, setBlockedUsers]);

	const loadContext = async (uid: string, hiddenIds: string[]) => {
		const [userSnap, filters, advancedSnap] = await Promise.all([
			getDoc(doc(db, "users", uid)),
			fetchUserFilters(uid),
			getDoc(doc(db, "advancedSearchPreferences", uid)).catch(() => null),
		]);
		const me = (userSnap.exists() ? userSnap.data() : {}) as User;
		const ctx: ExploreContext = {
			uid,
			gender: me.gender ?? null,
			meet: me.meet ?? null,
			interests: me.interests ?? [],
			preference: typeof me.preference === "number" ? me.preference : null,
			countryOfResidence: me.country_of_residence?.trim() || null,
			location: typeof me.latitude === "number" && typeof me.longitude === "number" ? [me.latitude, me.longitude] : null,
			ageRange: activeAgeRange(filters),
			hiddenIds,
		};
		const advanced = readAdvancedOptions(advancedSnap?.exists() ? advancedSnap.data() : null);
		return { me, filters, ctx, advanced };
	};

	const usersByNewest = () => query(collection(db, "users"), orderBy("created_at", "desc"));

	/** Reads `source` from `cursor` until `wanted` people match, or it runs out. */
	const scan = async (state: ListState, wanted: number, maxRead: number) => {
		let read = 0;
		while (!state.done && state.buffer.length < wanted && read < maxRead) {
			const page = state.cursor
				? query(state.source!, startAfter(state.cursor), limit(SCAN_BATCH))
				: query(state.source!, limit(SCAN_BATCH));
			const snap = await getDocs(page);
			read += snap.docs.length;
			for (const d of snap.docs) {
				const u = d.data() as User;
				if (matchesFilter(state.filter, state.ctx, u, state.advanced)) state.buffer.push(u);
			}
			state.cursor = snap.docs[snap.docs.length - 1] ?? state.cursor;
			if (snap.docs.length < SCAN_BATCH) state.done = true;
		}
	};

	/** Lists sorted by something other than sign-up date: read them whole. */
	const readWholeList = async (state: ListState, me: User, filters: Awaited<ReturnType<typeof fetchUserFilters>>) => {
		const keep = (people: User[]) => people.filter(u => matchesFilter(state.filter, state.ctx, u, state.advanced));
		if (state.filter === F.advanced && state.advanced.distance_km !== null && state.ctx.location) {
			// Advanced Search with Distance: everyone within it, nearest first.
			const results = await fetchProfilesWithinRadius(collection(db, "users"), state.ctx.location, state.advanced.distance_km);
			return sortNearestFirst(state.ctx, keep(results.map(r => r.profile)));
		}
		if (state.filter === F.online) {
			// Seen in the last few minutes, most recent first. People who
			// hide their online status have no lastSeen (functions/src/presence.ts).
			const snap = await getDocs(query(collection(db, "users"),
				where("status.lastSeen", ">=", Date.now() - RECENCY_WINDOW_MS),
				orderBy("status.lastSeen", "desc"), limit(MAX_FULL_SCAN)));
			return keep(snap.docs.map(d => d.data() as User));
		}
		if (state.filter === F.popular) {
			if (typeof me.latitude !== "number" || typeof me.longitude !== "number") return [];
			const radiusKm = searchRadiusKm(filters, me);
			const results = await fetchProfilesWithinRadius(collection(db, "users"), [me.latitude, me.longitude], radiusKm);
			return results
				.filter(r => matchesFilter(state.filter, state.ctx, r.profile, state.advanced))
				.sort((a, b) => (b.profile.popularity_score_30d ?? 0) - (a.profile.popularity_score_30d ?? 0) || a.distanceKm - b.distanceKm)
				.map(r => r.profile);
		}
		// Similar interest: everyone who shares one, most shared first.
		await scan(state, Number.MAX_SAFE_INTEGER, MAX_FULL_SCAN);
		const sorted = sortBySharedInterests(state.ctx, state.buffer);
		return sorted.map(u => ({ ...u, explore_shared_interests: sharedInterestCount(state.ctx.interests, u.interests) }));
	};

	const fetchProfilesBasedOnOption = async (append = false) => {
		if (!user?.uid) return;
		const request = append ? requestRef.current : ++requestRef.current;
		if (append) setLoadingMoreProfiles(true);
		else {
			setExploreDataLoading(true);
			setHasMoreProfiles(false);
		}
		setExploreError(null);
		if (!append) setExploreEmptyReason(null);
		try {
			let state = listRef.current;
			if (!append || !state) {
				const filter = (Object.values(F) as string[]).includes(selectedOption) ? selectedOption as ExploreFilterLabel : F.discover;
				const { me, filters, ctx, advanced } = await loadContext(user.uid, blockedUsers);
				state = { filter, ctx, advanced, source: null, cursor: null, done: false, buffer: [] };
				const reason = emptyReasonFor(filter, ctx, advanced);
				if (reason) {
					state.done = true;
					if (request === requestRef.current) {
						listRef.current = state;
						setExploreEmptyReason(reason);
						setProfiles([]);
					}
					return;
				}
				if (filter === F.online || filter === F.popular || filter === F.similar || (filter === F.advanced && advanced.distance_km !== null)) {
					state.source = usersByNewest();
					state.buffer = await readWholeList(state, me, filters);
					state.done = true;
				} else if (filter === F.newMembers) {
					const cutoff = new Date();
					cutoff.setDate(cutoff.getDate() - NEW_MEMBER_WINDOW_DAYS);
					state.source = query(collection(db, "users"), where("created_at", ">=", Timestamp.fromDate(cutoff)), orderBy("created_at", "desc"));
				} else {
					state.source = usersByNewest();
				}
			}

			await scan(state, PAGE_SIZE, MAX_SCAN_PER_PAGE);
			const page = state.buffer.splice(0, PAGE_SIZE);
			if (request !== requestRef.current) return;
			listRef.current = state;
			setProfiles(append ? [...profiles, ...page] : page);
			setHasMoreProfiles(state.buffer.length > 0 || !state.done);
		} catch (error) {
			console.error("Error fetching profiles:", error);
			if (request !== requestRef.current) return;
			setExploreError(error instanceof Error ? error.message : "Something went wrong loading profiles.");
			if (!append) setProfiles([]);
		} finally {
			if (request === requestRef.current) {
				setExploreDataLoading(false);
				setLoadingMoreProfiles(false);
			}
		}
	};

	const refreshProfiles = useCallback(async () => {
		try {
			await fetchBlockedUsers();
			await fetchProfilesBasedOnOption();
		} catch (error) {
			console.error("Error refreshing profiles:", error);
		}
		// fetchProfilesBasedOnOption is rebuilt every render; listing it would
		// give refreshProfiles a new identity each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [fetchBlockedUsers]);

	const loadMoreProfiles = useCallback(async () => {
		if (!hasMoreProfiles || loadingMoreProfiles) return;
		await fetchProfilesBasedOnOption(true);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [hasMoreProfiles, loadingMoreProfiles, selectedOption, profiles]);

	return { refreshProfiles, fetchBlockedUsers, fetchProfilesBasedOnOption, loadMoreProfiles, hasMoreProfiles, loadingMoreProfiles }
}

export default useProfileFetcher;

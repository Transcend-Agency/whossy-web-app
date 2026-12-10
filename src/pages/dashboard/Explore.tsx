import {collection, getDocs} from "firebase/firestore";
import { AnimatePresence, motion } from 'framer-motion';
import { query, Timestamp, where } from "firebase/firestore";
import { useEffect, useState } from 'react';
import Skeleton from 'react-loading-skeleton';
import 'react-loading-skeleton/dist/skeleton.css';
import DashboardPageContainer from '../../components/dashboard/DashboardPageContainer';
import ExploreGridProfile from '../../components/dashboard/ExploreGridProfile';
import { filterOptions, NEW_MEMBER_WINDOW_DAYS } from '@/constants';
import { useNavigate } from 'react-router-dom';
import { hidesOnlineStatus, isRecentlyOnline } from '@/utils/presence';
import { EXPLORE_FILTERS } from '@/utils/exploreFilters';
import useSyncUserLikes from '@/hooks/useSyncUserLikes';
import { useAuthStore } from '@/store/UserId';
import { Like } from '@/types/likingAndMatching';
import { User } from '@/types/user';
import { calculateAge } from '@/utils/age';
import toast from 'react-hot-toast';
import ActionButton from '@/components/ui/ActionButton';
import { pressable } from '@/utils/pressable';
import DiscoveryStateMessage from '@/components/dashboard/DiscoveryStateMessage';
import { db } from "@/firebase";
import useLikesAndMatchesStore from "@/store/LikesAndMatches.tsx";
import CustomIcon from "@/components/dashboard/CustomIcon.tsx";
import useDashboardStore from "@/store/useDashboardStore.tsx";
import useProfileFetcher from "@/hooks/useProfileFetcher.tsx";
import SelectedProfileView from "@/components/dashboard/SelectedProfileView";
import {useNavigationStore} from "@/store/NavigationStore.tsx";
import { ExploreSearchBar, ExploreSearchResults } from '@/components/dashboard/ExploreSearch';
import AdvancedSearchSettings from '@/components/dashboard/AdvancedSearchSettings';
import useUserSearch from '@/hooks/useUserSearch';

const Explore = () => {

    const {
        profiles,
        selectedProfile,
        setSelectedProfile,
        blockedUsers,
        selectedOption,
        setSelectedOption,
        exploreDataLoading,
        exploreError,
        exploreEmptyReason,
    } = useDashboardStore()
    const { fetchBlockedUsers, fetchProfilesBasedOnOption, refreshProfiles, loadMoreProfiles, hasMoreProfiles, loadingMoreProfiles } = useProfileFetcher()

    const { user } = useAuthStore();
    const { setLikes } = useLikesAndMatchesStore()
    const { userLikes } = useSyncUserLikes(user!.uid!);

    const loadingData = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]

    const [advancedSearchShowing, setAdvancedSearchShowing] = useState(false)
    // Global name search. Kept here (Explore stays mounted while a profile is
    // open) so going back from a result returns to the same search.
    const [searchTerm, setSearchTerm] = useState('')
    const userSearch = useUserSearch(searchTerm)
    const searching = searchTerm.trim().length > 0
    const { setActivePage: setPage } = useNavigationStore()
    const navigate = useNavigate()
    // Opens one of the profile pages (edit profile, interests) from an empty state.
    const openProfilePage = (page: Parameters<typeof setPage>[0]) => { setPage(page); navigate('/dashboard/user-profile') }
    const sharedInterestsBadge = (p: User) => selectedOption === EXPLORE_FILTERS.similar && p.explore_shared_interests ? `${p.explore_shared_interests} shared interest${p.explore_shared_interests === 1 ? '' : 's'}` : undefined
    const isOnlineNow = (p: User) => !hidesOnlineStatus(p) && isRecentlyOnline(p.status)

    useEffect(() => {
        setPage('user-profile')
    }, [setPage]);

    useEffect(() => {
        const fetchData = async () => {
            await fetchBlockedUsers();
        };
        fetchData().catch((err) => console.error("An error occurred while trying to fetch blocked users: ", err))
    }, [fetchBlockedUsers]);

    const fetchLikes = async () => {
        const likesCollection = collection(db, 'likes');
        const q = query(likesCollection, where("liker_id", "==", user?.uid));
        const likesSnapshot = await getDocs(q);

        const likes = likesSnapshot.docs.map(like => like.data() as Like)
        setLikes(likes)
    }

    const hasUserBeenLiked = (id: string) => {
        return Boolean(userLikes.filter(like => (like.liked_id === id)).length)
    }

    useEffect(() => {
        fetchLikes().catch((err) => console.error("An error occurred while trying to fetch Likes: ", err))
        fetchProfilesBasedOnOption().catch((err) => console.error("An error occurred while trying to fetch profiles: ", err))
        // Refetch only when the filter or blocked list changes. These fetchers
        // are rebuilt every render, so listing them would refetch every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedOption, blockedUsers]);

    const isNewUserFromDate = (timestampDate: string) => {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - NEW_MEMBER_WINDOW_DAYS);
        // @ts-expect-error Firebase timestamp comparison
        return timestampDate >= Timestamp.fromDate(cutoff);
    };


    // The fetcher already limits profiles to the Explore base pool
    // (utils/explorePool.ts). This used to filter again, more strictly: a
    // profile missing is_banned or public_search was hidden here but shown
    // on mobile.
    const noSearchResults = (profiles: User[]): number => profiles.length;

    const noSearchResult = (profiles: User[]): User[] => profiles;

    // useEffect(() => {
    //     setSelectedProfile(null)
    //     return () => setSelectedProfile(null)
    // }, [])

    return <>
        {!selectedProfile &&
            <>
                {
                    !advancedSearchShowing && <DashboardPageContainer className='explore-page h-screen lg:h-auto flex flex-col' span={2}>
                        <div className='explore flex-grow'>
                            <ExploreSearchBar value={searchTerm} onChange={setSearchTerm} />
                            {searching &&
                                <div className='explore-grid-container'>
                                    <ExploreSearchResults
                                        term={searchTerm}
                                        status={userSearch.status}
                                        results={userSearch.results}
                                        error={userSearch.error}
                                        onOpenProfile={(uid) => setSelectedProfile(uid)}
                                        hasBeenLiked={hasUserBeenLiked}
                                    />
                                </div>
                            }
                            {!searching && <>
                            <div className='filter'>
                                <div className='filter__left'>
                                    {filterOptions.map(item => <div key={item} {...pressable(() => setSelectedOption(item))} aria-pressed={selectedOption == item} className={`filter__item ${selectedOption == item && 'filter__item--active'}`}>{item}</div>)}
                                    <div {...pressable(() => { setSelectedOption('Advanced Search'); setAdvancedSearchShowing(true) })} aria-pressed={selectedOption == 'Advanced Search'} className={`filter__item advanced-search-btn2 ${selectedOption == 'Advanced Search' && 'filter__item--active'}`}>
                                        <CustomIcon />
                                        Advanced Search
                                    </div>
                                </div>
                                <div className='explore-grid-gradient-top'></div>
                            </div>
                            <div className='explore-grid-container'>
                                <AnimatePresence>
                                    {!exploreDataLoading && exploreError &&
                                        <DiscoveryStateMessage
                                            key="explore-error"
                                            title="Couldn't load profiles"
                                            subtitle={exploreError}
                                            actionLabel="Try again"
                                            onAction={() => fetchProfilesBasedOnOption().catch((err) => console.error("An error occurred while trying to fetch profiles: ", err))}
                                        />
                                    }

                                    {!exploreDataLoading && !exploreError && exploreEmptyReason === 'no-interests' &&
                                        <DiscoveryStateMessage
                                            key="explore-no-interests"
                                            title="Add some interests to use this filter"
                                            subtitle="You haven't added any interests to your profile yet, so we can't find people who share them."
                                            actionLabel="Add interests"
                                            onAction={() => openProfilePage('user-interests')}
                                        />
                                    }

                                    {!exploreDataLoading && !exploreError && exploreEmptyReason === 'no-preference' &&
                                        <DiscoveryStateMessage
                                            key="explore-no-preference"
                                            title="Choose what you're looking for"
                                            subtitle="Set your relationship preference to see people who want the same as you."
                                            actionLabel="Set relationship preference"
                                            onAction={() => openProfilePage('edit-profile')}
                                        />
                                    }

                                    {!exploreDataLoading && !exploreError && exploreEmptyReason === 'no-residence' &&
                                        <DiscoveryStateMessage
                                            key="explore-no-residence"
                                            title="Tell us where you live"
                                            subtitle="Add the country you live in to see people who live in other countries."
                                            actionLabel="Add where you live"
                                            onAction={() => openProfilePage('edit-profile')}
                                        />
                                    }

                                    {noSearchResults(profiles) === 0 && !exploreDataLoading && !exploreError && !exploreEmptyReason &&
                                        <DiscoveryStateMessage
                                            key="no-search-result"
                                            title={selectedOption === EXPLORE_FILTERS.online ? "Nobody you'd match with is online right now" : "No profiles match right now"}
                                            subtitle={selectedOption === EXPLORE_FILTERS.advanced ? "Try changing some of your search options." : selectedOption === EXPLORE_FILTERS.online ? "Check back later, or see everyone in Discover." : "Try a different filter, or check back soon as new people join every day."}
                                            actionLabel={selectedOption === EXPLORE_FILTERS.advanced ? "Adjust search" : selectedOption !== filterOptions[0] ? `Show ${filterOptions[0]}` : undefined}
                                            onAction={() => selectedOption === EXPLORE_FILTERS.advanced ? setAdvancedSearchShowing(true) : setSelectedOption(filterOptions[0])}
                                        />
                                    }

                                    {exploreDataLoading && noSearchResults(profiles) !== 0 &&
                                        <>
                                            {exploreDataLoading &&
                                                <motion.div key="explore-grid-loader" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className='explore-grid hidden md:grid'>
                                                    {[0, 1, 2, 3, 4].map((value, index) =>
                                                    (
                                                        <div key={index} className='explore-grid__column'>
                                                            {loadingData?.map((profile, index) => (
                                                                (index % 5 === value) &&
                                                                <Skeleton key={profile * index}
                                                                    containerClassName='explore-grid__profile'
                                                                    height={"100%"} />
                                                            ))}
                                                        </div>
                                                    )
                                                    )}
                                                </motion.div>
                                            }

                                            {exploreDataLoading && noSearchResults(profiles) !== 0 &&
                                                <motion.div key="mobile-grid-loader" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className='mobile-grid'>
                                                    {[0, 1, 2].map((value, index) =>
                                                    (
                                                        <div key={index} className='mobile-grid__column'>
                                                            {loadingData?.map((profile, index) => (
                                                                (index % 3 === value) &&
                                                                <Skeleton key={profile * index}
                                                                    containerClassName='explore-grid__profile'
                                                                    height={"100%"} />
                                                            ))}
                                                        </div>
                                                    )
                                                    )}
                                                </motion.div>}
                                        </>
                                    }

                                    {!exploreDataLoading && <>
                                        {!exploreDataLoading && noSearchResults(profiles) !== 0 &&
                                            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} key="explore-grid" className='explore-grid hidden md:grid'>

                                                {[0, 1, 2, 3, 4].map((value, index) => (
                                                    <div key={index} className={`explore-grid__column`}>
                                                        {noSearchResult(profiles).map((profile, index: number) => (
                                                            (index % 5 === value) &&
                                                            <ExploreGridProfile
                                                                // @ts-expect-error optional created_at field
                                                                isNewUser={isNewUserFromDate(profile.created_at as string)}
                                                                profile_image={profile.photos ? profile.photos![0] : undefined}
                                                                first_name={profile!.first_name!}
                                                                age={calculateAge(profile.date_of_birth) ?? 0}
                                                                onProfileClick={() => {
                                                                    setSelectedProfile(profile?.uid as string)
                                                                }}
                                                                isVerified={profile!.is_approved as boolean}
                                                                hasBeenLiked={hasUserBeenLiked(profile.uid!)}
                                                                isOnline={isOnlineNow(profile)}
                                                                badge={sharedInterestsBadge(profile)}
                                                                key={profile.uid}
                                                            />
                                                        ))}
                                                    </div>
                                                ))}

                                            </motion.div>
                                        }

                                        <motion.div key="mobile-grid" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className='mobile-grid'>

                                            {[0, 1, 2].map((value, i) => (
                                                <div key={i} className={`mobile-grid__column`}>
                                                    {noSearchResult(profiles).map((profile, index) => (
                                                        (index % 3 == value) &&
                                                        <ExploreGridProfile
                                                            key={`${index}-${profile.uid}`}
                                                            // @ts-expect-error optional created_at field
                                                            isNewUser={isNewUserFromDate(profile.created_at as string)}
                                                            // isNewUser={false}
                                                            profile_image={profile.photos ? profile.photos![0] : undefined}
                                                            first_name={profile!.first_name!}
                                                                age={calculateAge(profile.date_of_birth) ?? 0}
                                                            onProfileClick={() => setSelectedProfile(profile?.uid as string)}
                                                            isVerified={profile!.is_approved as boolean}
                                                            hasBeenLiked={hasUserBeenLiked(profile.uid!)}
                                                            isOnline={isOnlineNow(profile)}
                                                            badge={sharedInterestsBadge(profile)}
                                                        />
                                                    ))}
                                                </div>
                                            ))}

                                        </motion.div>
                                    </>}
                                </AnimatePresence>
                                {!exploreDataLoading && hasMoreProfiles &&
                                    <div className="w-full flex justify-center py-[2.4rem]">
                                        <ActionButton
                                            onClick={() => loadMoreProfiles().catch((err) => {
                                                console.error("An error occurred while trying to load more profiles: ", err);
                                                toast.error("Couldn't load more profiles. Please try again.");
                                            })}
                                            loading={loadingMoreProfiles}
                                            loadingText="Loading…"
                                            iconRight={
                                                <svg className="w-[1.6rem] h-[1.6rem]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                    <path d="m6 9 6 6 6-6" />
                                                </svg>
                                            }
                                        >
                                            Load more
                                        </ActionButton>
                                    </div>
                                }
                            </div>
                            </>}
                        </div>
                    </DashboardPageContainer>
                }

                {advancedSearchShowing && <DashboardPageContainer className='explore-page h-screen lg:h-auto' span={1}>
                    <AdvancedSearchSettings
                        uid={user?.uid as string}
                        onClose={() => {
                            setAdvancedSearchShowing(false);
                            if (selectedOption === 'Advanced Search') {
                                fetchProfilesBasedOnOption().catch((err) => console.error("An error occurred while trying to fetch profiles: ", err))
                            } else {
                                setSelectedOption('Advanced Search')
                            }
                        }}
                    />
                </DashboardPageContainer>
                }
            </>
        }
        {selectedProfile &&
            <SelectedProfileView
                onBackClick={() => { setSelectedProfile(null) }}
                onBlockChange={refreshProfiles}
            />}
    </>
}
export default Explore;
import { FC, useEffect } from "react";
import {arrayUnion, doc, setDoc, updateDoc} from "firebase/firestore";
import { db } from "@/firebase";
import { useOnboardingStore } from "@/store/OnboardingStore";
import { PictureData, usePhotoStore } from "@/store/PhotoStore";
import { useAuthStore } from "@/store/UserId";
import toast from "react-hot-toast";
import Button from "../ui/Button";
import BigSnapshots from "./BigSnapshots";
import OnboardingBackButton from "./OnboardingBackButton";
import OnboardingPage from "./OnboardingPage";
import SmallSnapshots from "./SmallSnapshots";
import { OnboardingProps } from "@/types/onboarding";
import { AdvancedSearchPreferences } from "@/types/user.ts";
import { toBirthDate } from "@/utils/birthDate";
import { buildDefaultFilters } from "@/utils/defaultFilters";
import { DEFAULT_SEARCH_RADIUS_KM, radiusFields } from "@/utils/units";

const ShareASnapshot: FC<OnboardingProps> = ({ advance, goBack }) => {
    const { photos, setPhotos, reset: resetPhoto } = usePhotoStore();
    const { updateOnboardingData, "onboarding-data": data } = useOnboardingStore();
    const { auth } = useAuthStore();

    const userSettings = {
        incoming_messages: true,
        public_search: true,
        read_receipts: true,
        online_status: true,
    };

    const uploadToFirestore = async () => {

        if (!auth?.uid) {
            console.error("User ID is undefined. Cannot update Firestore without a valid UID.");
            toast.error("An error occurred. Please try again.");
            return;
        }

        try {
            const userDocRef = doc(db, "users", auth.uid);

            await updateDoc(userDocRef, {
                bio: data["short-introduction"],
                // Always a real date: the onboarding store is kept in
                // localStorage as JSON, so after a reload this is an ISO string,
                // which is not a timestamp and is refused by the rules.
                date_of_birth: toBirthDate(data["date-of-birth"]),
                ...radiusFields(data["distance-search"] ?? DEFAULT_SEARCH_RADIUS_KM),
                drink: data["drinking-preference"],
                education: data.education,
                interests: data.interests,
                // Missing from drafts saved before this question was added.
                marital_status: data["marital-status"] ?? null,
                meet: data["gender-preference"],
                pets: data.pets,
                photos: Object.values(photos).filter(value => Boolean(value)),
                preference: data["relationship-preference"],
                smoke: data["smoking-preference"],
                workout: data["workout-preference"],
                uid: auth.uid,
                // Premium, credits, ban state and payment fields are owned by
                // the server and face_verification is only ever written as a
                // real submission, so none of them are set here.
                // created_at is set once at account creation (CreateAccount.tsx /
                // Login.tsx) and must never move — the "New members" filter (C2)
                // depends on it reflecting real signup date, not "reached this
                // onboarding step".
                blockedIds: arrayUnion(),
                // has_completed_onboarding stays false until TakeASelfie (the last
                // onboarding step) finishes — otherwise a user who closes the
                // browser here is marked complete and can never reach the
                // verification screen through signup again.
                user_settings: {
                    ...userSettings
                },
                tour_guide: {
                    explore: false,
                    "swipe-and-match": false,
                    matches: false,
                    chat: true,
                    "user-profile": false,
                    notification: true
                }
            });

            // No age_range: Advanced Search uses the Preferences age filter.
            await setDoc(doc(db, "advancedSearchPreferences", auth.uid as string), {
                gender: '',
                country: '',
                relationship_preference: null,
                religion: null,
            } as AdvancedSearchPreferences);

            // The mobile app creates this at onboarding too. Without it the
            // Preferences page has nothing to show for distance and age range
            // ("0 km", "NIL - NIL") and the matching deck has no saved search.
            await setDoc(
                doc(db, "filters", auth.uid as string),
                buildDefaultFilters(data["gender-preference"], data["distance-search"]),
                { merge: true }
            );

            resetPhoto();
        } catch (error) {
            console.error("Failed to update Firestore document:", error);
            toast.error("Failed to set up profile. Please try again.");
        }
    };

    useEffect(() => {
        const profilePhotoData: string[] = data["photos"] as string[];

        const photoData: PictureData = {
            imageOne: profilePhotoData[0] || null,
            imageTwo: profilePhotoData[1] || null,
            imageThree: profilePhotoData[2] || null,
            imageFour: profilePhotoData[3] || null,
            imageFive: profilePhotoData[4] || null,
            imageSix: profilePhotoData[5] || null,
        };

        setPhotos(photoData);
    }, [data, setPhotos]);

    return (
        <OnboardingPage>
            <section className="max-h-screen overflow-y-scroll mt-4">
                <h1 className="onboarding-page__header">Share a snapshot of you</h1>
                <div className="onboarding-page__text">
                    <p className="w-fit">Add at least 2 recent photos of yourself 🤗</p>
                    <p className="max-w-[400px] w-full">
                        Hint: Using your best photo could give a great first impression and the beginning of something great.
                    </p>
                    {/* Says up front that the photos are what the verification selfie is
                        checked against. Deliberately does not say which photo. */}
                    <p className="max-w-[400px] w-full mt-4 mb-20 font-semibold">
                        Your photos will be used to verify that it's really you, so make sure your face is clearly visible. If you change them later, you may need to verify again.
                    </p>
                </div>
                <BigSnapshots />
                <SmallSnapshots />
            </section>

            <div className="onboarding-page__section-one__buttons">
                <OnboardingBackButton onClick={goBack} />
                <Button
                    text="Continue"
                    onClick={async () => {
                        const validPhotos = Object.values(photos).filter((value) => Boolean(value));

                        if (validPhotos.length >= 2) {
                            uploadToFirestore()
                                .catch((e) => {
                                    toast.error("An error occurred while onboarding")
                                    console.error("Error onboarding user: ", e)
                                });

                                updateOnboardingData({ photos: validPhotos });
                                toast.success("Loading...")
                                advance();
                                resetPhoto();
                        } else {
                            toast.error("Please add at least 2 photos of yourself 🤗");
                        }
                    }}
                />
            </div>
        </OnboardingPage>
    );
};

export default ShareASnapshot;
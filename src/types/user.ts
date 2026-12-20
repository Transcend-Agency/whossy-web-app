import {GeoPoint, Timestamp } from "firebase/firestore";

export type User = {
  bio?: string | null;
  date_of_birth?: Timestamp | Date | null;
  created_at?: Timestamp | Date | null;
  // Swipe-deck radius: distance_km is the real value; distance is the same in
  // whole miles for app versions that predate km (see utils/units.ts).
  distance?: number | null;
  distance_km?: number | null;
  geohash?: string | null;
  is_premium?: boolean | null;
  drink?: number | null;
  education?: number | null;
  love_language?: number | null;
  meet?: number | null;
  pets?: number | null;
  photos?: string[] | null;
  preference?: number | null;
  smoke?: number | null;
  workout?: number | null;
  notifications?: boolean | null;
  auth_provider?: string | null;
  country_of_origin?: string | null;
  // Where they live, picked from a list (Explore "Outside my country", Advanced Search).
  country_of_residence?: string | null;
  // State code from data/states.json for that country; null when unset.
  state_of_residence?: string | null;
  // Set by Explore's Similar interest list for the card's "N shared interests"; never stored.
  explore_shared_interests?: number;
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  gender?: string | null;
  has_completed_account_creation?: boolean;
  has_completed_onboarding?: boolean;
  phone_number?: string | null;
  uid?: string | null;
  weight?: number | null;
  height?: number | null;
  religion?: number | null;
  interests?: string[] | null;
  is_approved?: boolean | null;
  reverify_by?: Timestamp | null;
  status?: {
    online: boolean;
    // null when the user hides their online status
    lastSeen: number | null;
  } | null;
  state?: string | null;
  family_goal?: number | null;
  marital_status?: number | null;
  zodiac?: number | null;
  user_settings?: {
    incoming_messages?: boolean;
    online_status?: boolean;
    public_search?: boolean;
    read_receipts?: boolean;
    email_notifications?: boolean;
  } | null;
  blockedIds?: string[] | null;
  location?: GeoPoint | null;
  latitude?: number | null;
  longitude?: number | null;
  geography?: {
    geohash: string,
    geopoint: GeoPoint
  };
  credit_balance?: number | null;
  /** Credits reserved by pending chat initiations (server-written only).
   *  Spendable balance = credit_balance − credits_on_hold. */
  credits_on_hold?: number | null;
  /** Rolling 30-day like count, maintained by functions/src/popularity.ts (C2).
   *  Client-readable, never client-written. */
  popularity_score_30d?: number | null;
  amount_paid_in_total?: {
    naira?: number | null,
    kenyan_shillings?: number | null,
  };
  paystack?: {
    charge_success?: {
      currency?: string
    },
    reference: string,
    subscription_code: string,
    email_token: string,
    customer_id: number,
    customer_code: string,
    authorization_code: string,
    status: string,
  } | null;
  currency?: string | null;
  is_banned?: boolean | null;
  // Nullable (not just optional): a client can explicitly clear a stale
  // pending submission back to never-submitted (see Photos.tsx's
  // cancels_pending_review case) — that's a distinct write from the field
  // simply never having been set, which firestore.rules also distinguishes.
  face_verification?: {
    retake_photo?: boolean | null;
    photo?: string | null;
    updated_at?: Timestamp | Date | null;
    challenge_id?: string | null;
    challenge_image_url?: string | null;
    status?: 'pending_review' | 'approved' | 'rejected' | 'revoked' | null;
    reviewed_by?: string | null;
    reviewed_at?: Timestamp | Date | null;
    /** Main profile photo at the moment of submission — what the reviewer actually approved against. */
    profile_photo_snapshot?: string | null;
    /** Set by the reviewer on rejection so the user knows what to correct. */
    rejection_reason?: string | null;
  } | null
  tour_guide?: {
    explore?: boolean;
    "swipe-and-match"?: boolean;
    matches?: boolean;
    chat?: boolean;
    "user-profile"?: boolean;
    "notification"?: boolean;
  }
};

export type UserFilters = {
  // The age filter: on when age_range is set, off when it's null or missing.
  // saved_age_range keeps the last range chosen (see utils/ageFilter.ts).
  age_range?: { max: number; min: number } | null;
  saved_age_range?: { max: number; min: number } | null;
  city?: string;
  distance?: number;
  distance_km?: number;
  communication_style?: number;
  country?: string;
  dietary?: number;
  drink?: number;
  education?: number;
  family_goals?: number;
  family_goal?: number;
  family_plans?: number;
  gender?: string;
  has_bio?: boolean;
  height_range?: { max: number; min: number };
  interests?: string[];
  marital_status?: number;
  love_language?: number;
  meet?: number;
  outreach?: boolean;
  pets?: number | null;
  preference?: number;
  religion?: number;
  similar_interest?: boolean;
  smoke?: number;
  weight_range?: { max: number; min: number };
  workout?: number;
  zodiac?: number;
};

export type AdvancedSearchPreferences = {
  age_range?: { max: number | null; min: number | null };
  gender?: string;
  relationship_preference?: number | null;
  height?: number;
  country?: string;
  religion?: number | null
}

export type UserProfile = User | UserFilters | AdvancedSearchPreferences;


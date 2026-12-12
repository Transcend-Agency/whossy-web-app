import React, { useEffect, useState } from "react";
import { deleteField, doc, getDoc, setDoc } from "firebase/firestore";
import { Oval } from "react-loader-spinner";
import { db } from "@/firebase";
import { countries, drinking, preference, religion, smoking } from "@/constants";
import DashboardSettingsModal from "./DashboardSettingsModal";
import SettingsGroup from "./SettingsGroup";
import AgeFilterSettings from "./AgeFilterSettings";
import ConfirmModal from "@/components/ui/ConfirmModal";
import ActionButton from "@/components/ui/ActionButton";
import { AdvancedOptions, NO_ADVANCED_OPTIONS, readAdvancedOptions } from "@/utils/exploreFilters";
import { countryHasStates, countryNameForCode, stateName } from "@/utils/residence";
import StateSelect from "@/components/ui/StateSelect";
import SliderBar from "@/components/ui/SliderBar";
import { DEFAULT_ADVANCED_DISTANCE_KM, MAX_DISTANCE_KM, kmLabel, savedKm } from "@/utils/units";
import { notifyError } from "@/utils/notifyError";
import { pressable } from "@/utils/pressable";

/**
 * Advanced Search's options (spec: "Explore Filter Cleanup" in the Whossy
 * vault). The same options as the mobile app, saved once in
 * advancedSearchPreferences/{uid} under the same field names, so a change on
 * one app shows on the other. Every option starts at "Any".
 */

type OptionKey = Exclude<keyof AdvancedOptions, "gender"> | "gender";

const GENDER_OPTIONS: { value: AdvancedOptions["gender"]; label: string }[] = [
	{ value: null, label: "Same as my profile" },
	{ value: "Male", label: "Men" },
	{ value: "Female", label: "Women" },
	{ value: "Everyone", label: "Everyone" },
];

// The mobile app's drinking list has a fifth answer the web profile list
// doesn't; both save the same index, so search offers all five.
const DRINK_OPTIONS = drinking.length >= 5 ? drinking : [...drinking, "Not my thing"];

// The last smoking answer is "Not my thing" on the web profile and "Doesn't
// smoke" on mobile (same saved index); search uses the clearer wording.
const SMOKE_OPTIONS = smoking.map((s, i) => (i === 4 ? "Doesn't smoke" : s));

type ListKey = Exclude<OptionKey, "gender" | "country_code" | "state_code" | "distance_km">;

const LISTS: Record<ListKey, readonly string[]> = {
	relationship_preference: preference,
	smoke: SMOKE_OPTIONS,
	drink: DRINK_OPTIONS,
	religion,
};

const TITLES: Record<OptionKey, string> = {
	gender: "Gender",
	relationship_preference: "Relationship preference",
	country_code: "Where they live",
	state_code: "State they live in",
	distance_km: "Distance",
	smoke: "Smoking",
	drink: "Drinking",
	religion: "Religion",
};

// Field names older app versions used for the same options. Saving or
// resetting clears them, so nothing stale is read back.
const LEGACY_FIELDS = ["meet", "preference", "country", "zodiac", "education", "love_language", "family_goal", "communication_style", "workout", "pets", "dietary", "marital_status", "height_range", "weight_range", "city", "similar_interest", "has_bio", "interests", "age_range"];

function valueLabel(key: OptionKey, o: AdvancedOptions): string {
	if (key === "gender") return GENDER_OPTIONS.find((g) => g.value === o.gender)?.label ?? "Same as my profile";
	if (key === "country_code") return countryNameForCode(o.country_code) ?? "Any";
	if (key === "state_code") return stateName(o.country_code, o.state_code) ?? "Any";
	if (key === "distance_km") return o.distance_km === null ? "Any" : `Within ${kmLabel(o.distance_km)}`;
	const v = o[key];
	return v === null ? "Any" : LISTS[key][v] ?? "Any";
}

interface Props {
	uid: string;
	// Back to the results.
	onClose: () => void;
}

const AdvancedSearchSettings: React.FC<Props> = ({ uid, onClose }) => {
	const [options, setOptions] = useState<AdvancedOptions>(NO_ADVANCED_OPTIONS);
	const [editing, setEditing] = useState<OptionKey | null>(null);
	const [draft, setDraft] = useState<string | number | null>(null);
	const [saving, setSaving] = useState(false);
	const [confirmReset, setConfirmReset] = useState(false);

	useEffect(() => {
		getDoc(doc(db, "advancedSearchPreferences", uid))
			.then((snap) => setOptions(readAdvancedOptions(snap.exists() ? snap.data() : null)))
			.catch((e) => console.error("Couldn't read Advanced Search options:", e));
	}, [uid]);

	const save = async (next: AdvancedOptions) => {
		setSaving(true);
		try {
			const legacy = Object.fromEntries(LEGACY_FIELDS.map((f) => [f, deleteField()]));
			await setDoc(doc(db, "advancedSearchPreferences", uid), { ...legacy, ...next }, { merge: true });
			setOptions(next);
			setEditing(null);
		} catch (e) {
			notifyError("Couldn't save your search options. Please try again.")(e);
		} finally {
			setSaving(false);
		}
	};

	const open = (key: OptionKey) => {
		// Distance opens on a starting value; "Any" sets it back.
		setDraft(key === "distance_km" ? options.distance_km ?? DEFAULT_ADVANCED_DISTANCE_KM : options[key] as string | number | null);
		setEditing(key);
	};

	/** The options after saving `draft` for the option being edited. */
	const withDraft = (key: OptionKey): AdvancedOptions => {
		if (key === "distance_km") return { ...options, distance_km: draft === null ? null : savedKm(draft as number) };
		// A different country (or none) clears the state.
		if (key === "country_code") return { ...options, country_code: draft as string | null, state_code: draft === options.country_code ? options.state_code : null };
		return { ...options, [key]: draft } as AdvancedOptions;
	};

	const choices: { value: string | number | null; label: string }[] = !editing || editing === "state_code" || editing === "distance_km"
		? []
		: editing === "gender"
			? GENDER_OPTIONS
			: editing === "country_code"
				? [{ value: null, label: "Any" }, ...countries.map((c) => ({ value: c.code, label: `${c.flag}  ${c.name}` }))]
				: [{ value: null, label: "Any" }, ...LISTS[editing].map((label, i) => ({ value: i, label }))];

	// State only once a country with states is chosen.
	const keys: OptionKey[] = ["gender", "relationship_preference", "country_code",
		...(options.country_code && countryHasStates(options.country_code) ? ["state_code" as const] : []),
		"distance_km", "smoke", "drink", "religion"];

	return (
		<div className="settings-page__container">
			<ConfirmModal
				show={confirmReset}
				tone="primary"
				title="Reset your search options?"
				message="Every option goes back to Any. Your age filter is shared with Preferences and stays as it is."
				confirmLabel="Reset"
				onCancel={() => setConfirmReset(false)}
				onConfirm={() => { setConfirmReset(false); save(NO_ADVANCED_OPTIONS) }}
			/>
			<DashboardSettingsModal
				showing={editing !== null}
				hideModal={() => setEditing(null)}
				title={editing ? TITLES[editing] : ""}
				save={<button className="modal__body__header__save-button" onClick={() => editing && save(withDraft(editing))}>
					{!saving ? "Save" : <Oval color="#485FE6" secondaryColor="#485FE6" width={20} height={20} />}
				</button>}
			>
				{editing === "distance_km" ? (
					<div className="w-full flex flex-col gap-y-6 px-2">
						<p className="text-[1.6rem] font-medium">{draft === null ? "Any distance" : `Within ${kmLabel(draft as number)}`}</p>
						<SliderBar min={0} max={MAX_DISTANCE_KM} val={(draft as number | null) ?? DEFAULT_ADVANCED_DISTANCE_KM} rangeColor="#485FE6" trackColor="#E7E7E7"
							getValue={(v) => setDraft(v)} />
						<div className="flex justify-between text-[1.2rem] text-[#8A8A8E]"><span>0 km</span><span>{MAX_DISTANCE_KM} km</span></div>
						<p className="text-[1.2rem] text-[#8A8A8E]">Nearest people show first. People who haven't shared their location don't show.</p>
						<button className={`modal__select-options__option ${draft === null && "modal__select-options__option--selected"}`} onClick={() => setDraft(null)}>Any distance</button>
					</div>
				) : editing === "state_code" ? (
					<StateSelect countryCode={options.country_code} value={draft as string | null} onChange={setDraft} allowAny />
				) : editing === "country_code" ? (
					<select aria-label="Where they live" value={draft ?? ""} onChange={(e) => setDraft(e.target.value || null)} className="block w-full border-gray-300 py-4 px-2 rounded-md text-[1.4rem]" style={{ border: "1px solid #a1a1a1" }}>
						{choices.map((c) => <option key={String(c.value)} value={c.value ?? ""}>{c.label}</option>)}
					</select>
				) : (
					<div className="modal__select-options">
						{choices.map((c) => (
							<div key={String(c.value)} {...pressable(() => setDraft(c.value))} className={`modal__select-options__option ${draft === c.value && "modal__select-options__option--selected"}`}>{c.label}</div>
						))}
					</div>
				)}
			</DashboardSettingsModal>

			<div className="settings-page__title">
				<button onClick={onClose} className="settings-page__title__left">
					<img src="/assets/icons/back-arrow-black.svg" className="settings-page__title__icon" alt="" />
					<p>Advanced Search</p>
				</button>
				<button onClick={() => setConfirmReset(true)} className="self-center text-[#485FE6]">Reset</button>
			</div>
			{/* The Preferences age filter, so age is one setting in both places. */}
			<div className="bg-[#F6F6F6] py-2 mb-3">
				<AgeFilterSettings place="advanced-search" />
			</div>
			<SettingsGroup data={keys.map((k) => [TITLES[k], valueLabel(k, options), () => open(k)])} />
			<p className="text-[1.2rem] text-[#8A8A8E] mt-4 px-2">
				Gender here only changes Advanced Search. Everyone shown still wants to meet someone of your gender.
			</p>
			<div className="flex justify-center mt-8">
				<ActionButton onClick={onClose}>Show results</ActionButton>
			</div>
		</div>
	);
};

export default AdvancedSearchSettings;

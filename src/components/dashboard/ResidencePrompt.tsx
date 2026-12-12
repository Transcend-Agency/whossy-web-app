import { AnimatePresence } from "framer-motion";
import { FC, useEffect, useState } from "react";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { db } from "@/firebase";
import { countries } from "@/constants";
import { useAuthStore } from "@/store/UserId";
import Modal from "@/components/ui/Modal";
import ActionButton from "@/components/ui/ActionButton";
import StateSelect from "@/components/ui/StateSelect";
import { countryHasStates, isResidenceComplete, onlyStateOf } from "@/utils/residence";
import { RESIDENCE_PROMPT_SNOOZE_MS, residencePromptKey, shouldPromptForResidence } from "@/utils/residencePrompt";
import { notifyError } from "@/utils/notifyError";

/**
 * Asks people who signed up before states were added (or never set where
 * they live) for their state and, if missing, their country. "Later" holds it
 * back for a few days. Never shown once where they live is complete.
 */
const ResidencePrompt: FC = () => {
	const { auth } = useAuthStore();
	const uid = auth?.uid;
	const [show, setShow] = useState(false);
	const [hadCountry, setHadCountry] = useState(false);
	const [country, setCountry] = useState("");
	const [state, setState] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (!uid) return;
		let cancelled = false;
		getDoc(doc(db, "users", uid))
			.then((snap) => {
				if (cancelled || !snap.exists()) return;
				const me = snap.data();
				const raw = localStorage.getItem(residencePromptKey(uid));
				const snoozedUntil = raw && !Number.isNaN(Number(raw)) ? Number(raw) : null;
				if (!shouldPromptForResidence(me, snoozedUntil)) return;
				const c = typeof me.country_of_residence === "string" ? me.country_of_residence : "";
				setHadCountry(!!c);
				setCountry(c);
				setState(onlyStateOf(c));
				setShow(true);
			})
			.catch((e) => console.error("Couldn't check where you live:", e));
		return () => { cancelled = true };
	}, [uid]);

	const later = () => {
		if (uid) localStorage.setItem(residencePromptKey(uid), String(Date.now() + RESIDENCE_PROMPT_SNOOZE_MS));
		setShow(false);
	};

	const save = async () => {
		if (!uid || !isResidenceComplete(country, state)) return;
		setSaving(true);
		try {
			await updateDoc(doc(db, "users", uid), {
				country_of_residence: country,
				state_of_residence: countryHasStates(country) ? state : null,
			});
			setShow(false);
		} catch (e) {
			notifyError("Couldn't save where you live. Please try again.")(e);
		} finally {
			setSaving(false);
		}
	};

	return (
		<AnimatePresence>
			{show && (
				<Modal key="residence-prompt" onClose={later}>
					<div role="dialog" aria-labelledby="residence-prompt-title"
						className="bg-white rounded-[1.6rem] p-[2.4rem] w-[min(40rem,calc(100vw-4rem))] flex flex-col gap-[1.2rem] shadow-xl">
						<h2 id="residence-prompt-title" className="text-[2rem] font-bold text-[#121212] text-center">Where do you live?</h2>
						<p className="text-[1.4rem] leading-[1.5] text-[#8A8A8E] text-center">
							{hadCountry ? "Add your state so people near you can find you." : "Add where you live so people near you can find you."}
						</p>
						<select aria-label="Country you live in" value={country} onChange={(e) => { setCountry(e.target.value); setState(onlyStateOf(e.target.value)) }}
							className="block w-full border-gray-300 py-4 px-2 rounded-md shadow-sm text-[1.4rem]" style={{ border: "1px solid #a1a1a1" }}>
							<option value="" disabled>Choose a country</option>
							{countries.map((c) => <option key={c.code} value={c.code}>{c.flag}  {c.name}</option>)}
						</select>
						<StateSelect countryCode={country} value={state} onChange={setState} />
						<div className="flex flex-col gap-[0.8rem] mt-[0.8rem]">
							<ActionButton loading={saving} disabled={!isResidenceComplete(country, state)} onClick={save} className="w-full">Save</ActionButton>
							<ActionButton variant="ghost" onClick={later} disabled={saving} className="w-full !text-[#121212]">Later</ActionButton>
						</div>
					</div>
				</Modal>
			)}
		</AnimatePresence>
	);
};

export default ResidencePrompt;

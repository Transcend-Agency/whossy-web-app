import React from "react";
import { statesFor } from "@/utils/residence";

interface Props {
	countryCode: string | null | undefined;
	value: string | null | undefined;
	onChange: (code: string | null) => void;
	className?: string;
	hasError?: boolean;
	/** First option, shown before a state is picked. */
	placeholder?: string;
	/** Offer "Any" (search options) instead of a disabled placeholder. */
	allowAny?: boolean;
}

/**
 * Picks a state of `countryCode` from the shared states list. Renders
 * nothing for a country that has no states.
 */
const StateSelect: React.FC<Props> = ({ countryCode, value, onChange, className, hasError, placeholder = "Choose your state or region", allowAny }) => {
	const states = statesFor(countryCode);
	if (states.length === 0) return null;
	return (
		<select
			aria-label="State or region"
			value={value ?? ""}
			onChange={(e) => onChange(e.target.value || null)}
			className={className ?? "block w-full border-gray-300 py-4 px-2 rounded-md shadow-sm text-[1.4rem]"}
			style={{ border: `1px solid ${hasError ? "#F2243E" : "#a1a1a1"}` }}
		>
			{allowAny ? <option value="">Any</option> : <option value="" disabled>{placeholder}</option>}
			{states.map((s) => (
				<option key={s.code} value={s.code}>{s.name}</option>
			))}
		</select>
	);
};

export default StateSelect;

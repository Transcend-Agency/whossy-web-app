import { doc, updateDoc } from "firebase/firestore";
import React, { useState } from "react";
import OnboardingButton from "./OnboardingButton";
import OnboardingPage from "./OnboardingPage";
import StateSelect from "@/components/ui/StateSelect";
import { countries } from "@/constants";
import { db } from "@/firebase";
import { notifyError } from "@/utils/notifyError";
import { countryHasStates, isResidenceComplete, onlyStateOf } from "@/utils/residence";

interface Props {
  uid: string;
  initialCountry: string;
  onSaved: () => void;
}

const SELECT_CLASS = "block w-full max-w-[320px] bg-white py-[1.4rem] px-[1.2rem] rounded-[0.8rem] text-[1.6rem]";

/**
 * Asks for the country and state before onboarding starts, for people whose
 * account was made before sign-up asked for both. It can't be skipped.
 */
const WhereDoYouLive: React.FC<Props> = ({ uid, initialCountry, onSaved }) => {
  const [country, setCountry] = useState(initialCountry);
  const [state, setState] = useState<string | null>(onlyStateOf(initialCountry));
  const [saving, setSaving] = useState(false);
  const complete = isResidenceComplete(country, state);

  const save = async () => {
    if (!complete || saving) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, "users", uid), {
        country_of_residence: country,
        state_of_residence: countryHasStates(country) ? state : null,
      });
      onSaved();
    } catch (e) {
      notifyError("Couldn't save where you live. Please try again.")(e);
      setSaving(false);
    }
  };

  return (
    <OnboardingPage>
      <h1 className="onboarding-page__header">Where do you live?</h1>
      <p className="onboarding-page__text">
        This helps people near you find you. You can always change this later.
      </p>
      <div className="flex flex-col gap-[1.6rem] my-[4rem]">
        <select
          aria-label="Country you live in"
          value={country}
          onChange={(e) => {
            setCountry(e.target.value);
            setState(onlyStateOf(e.target.value));
          }}
          className={SELECT_CLASS}
          style={{ border: "1px solid #a1a1a1" }}
        >
          <option value="" disabled>Country you live in</option>
          {countries.map((c) => (
            <option key={c.code} value={c.code}>{c.flag}  {c.name}</option>
          ))}
        </select>
        <StateSelect countryCode={country} value={state} onChange={setState} className={SELECT_CLASS} />
      </div>
      <div className="onboarding-page__section-one__buttons">
        <OnboardingButton
          advance={save}
          selected={complete && !saving ? true : null}
          error={saving ? "Saving, one moment" : country ? "Choose your state or region" : "Choose the country you live in"}
        />
      </div>
    </OnboardingPage>
  );
};

export default WhereDoYouLive;

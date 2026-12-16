import OnboardingBackButton from "./OnboardingBackButton";
import OnboardingButton from "./OnboardingButton";
import Skip from "./Skip";
import RegularOptions from "./RegularOptions";
import React, { useState } from "react";
import { OnboardingProps } from "@/types/onboarding.ts";
import OnboardingPage from "./OnboardingPage";
import { useOnboardingStore } from "../../store/OnboardingStore";
import { marital_status } from "@/constants";

const MaritalStatus: React.FC<OnboardingProps> = ({ advance, goBack }) => {
  const { updateOnboardingData, "onboarding-data": data } = useOnboardingStore();
  const [active, setActive] = useState<number | null>(data["marital-status"] ?? null);

  return (
    <OnboardingPage>
      <Skip advance={advance} />
      <h1 className="onboarding-page__header">What's your marital status?</h1>
      <p className="onboarding-page__text">You can always change this later.</p>
      <div className="onboarding-page__regular-options-container">
        {marital_status.map((item, i) => (
          <RegularOptions key={item} desc={item} index={i} active={active} onclick={() => setActive(i)} />
        ))}
      </div>
      <div className="onboarding-page__section-one__buttons">
        <OnboardingBackButton onClick={goBack} />
        <OnboardingButton
          selected={active}
          advance={() => {
            updateOnboardingData({ "marital-status": active });
            advance();
          }}
        />
      </div>
    </OnboardingPage>
  );
};

export default MaritalStatus;

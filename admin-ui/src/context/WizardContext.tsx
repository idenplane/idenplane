import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import type { WizardState } from '../api/wizard';
import { STEP_KEYS } from '../components/SetupWizard/steps';

interface WizardContextValue {
  draft: WizardState;
  setDraft: (draft: WizardState) => void;
  formRef: RefObject<HTMLFormElement | null>;
  currentStep: number;
  setCurrentStep: (step: number) => void;
  next: (saved?: WizardState) => void;
  previous: () => void;
  reset: (empty: WizardState) => void;
  canGoPrevious: boolean;
  isLastStep: boolean;
  progress: number;
  wizardSkipped: boolean;
  busy: boolean;
  getStepInfo: (step: number) => { completed: boolean };
}

const WizardContext = createContext<WizardContextValue | null>(null);
const lastStep = STEP_KEYS.length - 1;

// Older consoles could advance past required steps without saving them.
function resumeAt(state: WizardState) {
  if (!state.adminUsername || !state.adminEmail) return 0;
  if (!state.realmName) return 1;
  const limit = state.clientId && state.redirectUris?.length ? lastStep : 3;
  return Math.max(0, Math.min(state.currentStep, limit));
}

export function WizardProvider({ children, initialState }: {
  children: ReactNode;
  initialState: WizardState;
}) {
  const [draft, setDraft] = useState(initialState);
  const [step, setStep] = useState(() => resumeAt(initialState));
  const [revision, setRevision] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const busy = useIsMutating({ mutationKey: ['setup-wizard'] }) > 0;

  // Sidebar navigation can only go back. Only a successful save advances.
  function setCurrentStep(index: number) {
    if (!busy && index >= 0 && index <= step) setStep(index);
  }

  function next(saved?: WizardState) {
    if (saved) setDraft(saved);
    setStep(Math.min(step + 1, lastStep));
  }

  function reset(empty: WizardState) {
    setDraft(empty);
    setStep(0);
    // Also discard unsaved input if reset was requested on the first step.
    setRevision((value) => value + 1);
  }

  return (
    <WizardContext.Provider key={revision} value={{
      draft,
      setDraft,
      formRef,
      currentStep: step,
      setCurrentStep,
      next,
      previous: () => setCurrentStep(step - 1),
      reset,
      canGoPrevious: step > 0,
      isLastStep: step === lastStep,
      progress: (step / lastStep) * 100,
      wizardSkipped: draft.skipped,
      busy,
      getStepInfo: (index) => ({ completed: index < draft.currentStep }),
    }}>
      {children}
    </WizardContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- provider and hook share a context
export function useWizard(): WizardContextValue {
  const value = useContext(WizardContext);
  if (!value) {
    // eslint-disable-next-line idenplane-i18n/no-literal-ui-text -- developer error
    throw new Error('useWizard must be used inside <WizardProvider>');
  }
  return value;
}

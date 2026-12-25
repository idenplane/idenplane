import { Activity, useEffect, useState, type ComponentProps } from 'react';
import {
  ADMIN_MFA_EVENT,
  STEP_UP_DONE_EVENT,
  type AdminMfaEventDetail,
} from '../../api/client';
import ConfirmDialog from '../../components/ConfirmDialog';

/** Pause the confirmation and its focus trap while withStepUp waits for the MFA prompt. */
export default function StepUpConfirmDialog(
  props: ComponentProps<typeof ConfirmDialog>,
) {
  const [verifying, setVerifying] = useState(false);
  useEffect(() => {
    const start = (event: Event) => {
      const { code } = (event as CustomEvent<AdminMfaEventDetail>).detail;
      if (
        code === 'admin_recent_mfa_required' ||
        code === 'admin_mfa_step_up_required'
      ) {
        setVerifying(true);
      }
    };
    const finish = () => setVerifying(false);
    window.addEventListener(ADMIN_MFA_EVENT, start);
    window.addEventListener(STEP_UP_DONE_EVENT, finish);
    return () => {
      window.removeEventListener(ADMIN_MFA_EVENT, start);
      window.removeEventListener(STEP_UP_DONE_EVENT, finish);
    };
  }, []);

  return (
    <Activity mode={verifying ? 'hidden' : 'visible'}>
      <ConfirmDialog {...props} />
    </Activity>
  );
}

/**
 * The wizard's steps in order; each is the key of its texts in the
 * `setup-wizard` namespace (`steps.<key>.title`, `.name`, `.description`, `.help`).
 */
export const STEP_KEYS = ['adminAccount', 'realmSettings', 'smtp', 'firstClient', 'sdk', 'testAuth'] as const;

export type StepKey = (typeof STEP_KEYS)[number];

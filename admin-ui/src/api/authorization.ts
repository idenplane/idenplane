import apiClient from './client';

/** The condition operators the policy engine evaluates (src/authorization/policy-engine.ts). */
export const CONDITION_OPERATORS = [
  'equals',
  'notEquals',
  'contains',
  'in',
  'notIn',
  'greaterThan',
  'lessThan',
  'matches',
  'ipInRange',
] as const;

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

/** One condition: `field` is a dot path into the request, e.g. "subject.roles". */
export interface PolicyCondition {
  field: string;
  operator: ConditionOperator;
  value: unknown;
}

/** The four condition lists of a policy, in evaluation order. */
export const CONDITION_CATEGORIES = [
  'subjectConditions',
  'resourceConditions',
  'actionConditions',
  'environmentConditions',
] as const;

export type ConditionCategory = (typeof CONDITION_CATEGORIES)[number];

/** A policy as the admin API returns it. */
export interface AuthPolicy {
  id: string;
  realmId: string;
  name: string;
  description: string | null;
  enabled: boolean;
  effect: 'ALLOW' | 'DENY';
  priority: number;
  logic: 'AND' | 'OR';
  /** Scoped to this client (its clientId); null applies to every client. */
  clientId: string | null;
  subjectConditions: PolicyCondition[] | null;
  resourceConditions: PolicyCondition[] | null;
  actionConditions: PolicyCondition[] | null;
  environmentConditions: PolicyCondition[] | null;
  createdAt: string;
  updatedAt: string;
}

/** What the create and update endpoints take. `null` clears a field on update. */
export interface PolicyInput {
  name?: string;
  description?: string | null;
  enabled?: boolean;
  effect?: 'ALLOW' | 'DENY';
  priority?: number;
  logic?: 'AND' | 'OR';
  clientId?: string | null;
  subjectConditions?: PolicyCondition[];
  resourceConditions?: PolicyCondition[];
  actionConditions?: PolicyCondition[];
  environmentConditions?: PolicyCondition[];
}

/** The request a single policy is tested against. */
export interface PolicyTestRequest {
  subject: {
    userId?: string;
    roles?: string[];
    groups?: string[];
    attributes?: Record<string, unknown>;
  };
  resource: {
    type?: string;
    id?: string;
    ownerId?: string;
    attributes?: Record<string, unknown>;
  };
  action: string;
  environment?: { ip?: string; time?: string };
}

export interface PolicyTestResult {
  matched: boolean;
  effect: 'ALLOW' | 'DENY';
  detail: unknown;
}

export interface PolicyEvaluationRequest extends PolicyTestRequest {
  clientId?: string;
}

export interface PolicyEvaluation {
  decision: 'ALLOW' | 'DENY';
  reason: string;
  matchedPolicies: unknown[];
  evaluatedCount: number;
}

export async function evaluatePolicies(
  realmName: string,
  request: PolicyEvaluationRequest,
): Promise<PolicyEvaluation> {
  const { data } = await apiClient.post<PolicyEvaluation>(
    `/realms/${encodeURIComponent(realmName)}/policies/evaluate`,
    request,
  );
  return data;
}

export async function getPolicies(realmName: string): Promise<AuthPolicy[]> {
  const { data } = await apiClient.get<AuthPolicy[]>(
    `/realms/${encodeURIComponent(realmName)}/policies`,
  );
  return data;
}

export async function getPolicy(
  realmName: string,
  id: string,
): Promise<AuthPolicy> {
  const { data } = await apiClient.get<AuthPolicy>(
    `/realms/${encodeURIComponent(realmName)}/policies/${id}`,
  );
  return data;
}

export async function createPolicy(
  realmName: string,
  payload: PolicyInput,
): Promise<AuthPolicy> {
  const { data } = await apiClient.post<AuthPolicy>(
    `/realms/${encodeURIComponent(realmName)}/policies`,
    payload,
  );
  return data;
}

export async function updatePolicy(
  realmName: string,
  id: string,
  payload: PolicyInput,
): Promise<AuthPolicy> {
  const { data } = await apiClient.put<AuthPolicy>(
    `/realms/${encodeURIComponent(realmName)}/policies/${id}`,
    payload,
  );
  return data;
}

export async function deletePolicy(
  realmName: string,
  id: string,
): Promise<void> {
  await apiClient.delete(
    `/realms/${encodeURIComponent(realmName)}/policies/${id}`,
  );
}

export async function testPolicy(
  realmName: string,
  id: string,
  request: PolicyTestRequest,
): Promise<PolicyTestResult> {
  const { data } = await apiClient.post<PolicyTestResult>(
    `/realms/${encodeURIComponent(realmName)}/policies/${id}/test`,
    request,
  );
  return data;
}

export interface UserDecisionRequest {
  /** The user's id or username. */
  user: string;
  action: string;
  /** Decide as this client: its client-scoped policies apply too. */
  clientId?: string;
  resource?: PolicyTestRequest['resource'];
  environment?: PolicyTestRequest['environment'] & {
    attributes?: Record<string, unknown>;
  };
}

export interface UserDecision {
  decision: 'PERMIT' | 'DENY' | 'NOT_APPLICABLE';
  reason?: string;
  policies: string[];
  /** The subject the server built from the user. */
  subject: Record<string, unknown>;
}

/** The decision for a stored user, with the subject built by the server. */
export async function decideForUser(
  realmName: string,
  payload: UserDecisionRequest,
): Promise<UserDecision> {
  const { data } = await apiClient.post<UserDecision>(
    `/realms/${encodeURIComponent(realmName)}/policies/decide`,
    payload,
  );
  return data;
}

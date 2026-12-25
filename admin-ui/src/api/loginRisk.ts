import apiClient from './client';

export const riskLevels = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const riskActions = ['ALLOW', 'STEP_UP', 'BLOCK'] as const;

export interface LoginAssessment {
  id: string;
  createdAt: string;
  loginEventId: string | null;
  userId: string;
  riskScore: number;
  riskLevel: (typeof riskLevels)[number];
  action: (typeof riskActions)[number];
  ipAddress: string | null;
  geoLocation: string | null;
  deviceFingerprint: string | null;
  userAgent: string | null;
  signals: {
    name: string;
    score: number;
    weight: number;
    triggered: boolean;
    reason: string;
  }[];
}

interface Counts {
  total: number;
  blocked: number;
  stepUp: number;
}
export interface LoginRiskDashboard extends Counts {
  period: { from: string; to: string };
  avgRiskScore: number;
  distribution: Record<LoginAssessment['riskLevel'], number>;
  trend: (Counts & { date: string })[];
}

interface AssessmentFilters {
  userId?: string;
  riskLevel?: string;
  action?: string;
  first: number;
  max: number;
}

function assessments(realm: string) {
  return `/realms/${encodeURIComponent(realm)}/risk-assessments`;
}

export async function getLoginAssessments(
  realm: string,
  params: AssessmentFilters,
) {
  const { data } = await apiClient.get<{
    items: LoginAssessment[];
    total: number;
    first: number;
    max: number;
  }>(assessments(realm), { params });
  return data;
}

export async function getLoginRiskDashboard(realm: string) {
  const { data } = await apiClient.get<LoginRiskDashboard>(
    `${assessments(realm)}/dashboard`,
  );
  return data;
}

export async function getLoginAssessment(realm: string, id: string) {
  const { data } = await apiClient.get<LoginAssessment>(
    `${assessments(realm)}/${encodeURIComponent(id)}`,
  );
  return data;
}

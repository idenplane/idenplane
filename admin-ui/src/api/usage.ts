import apiClient from './client';

interface UserCounts {
  users: number;
  monthlyActiveUsers: number;
}

interface InstanceUsage {
  period: {
    month: string;
    complete: boolean;
    closed: boolean;
    pruned: boolean;
  };
  tracking: { since: string | null };
  retention: { oldestMonth: string | null };
  totals: UserCounts & { realms: number };
  realms: (UserCounts & {
    id: string;
    name: string | null;
    deleted: boolean;
  })[];
}

export async function getInstanceUsage(month: string) {
  const { data } = await apiClient.get<InstanceUsage>('/system/usage', {
    params: { month },
  });
  return data;
}

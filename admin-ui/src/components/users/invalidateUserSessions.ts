import type { QueryClient } from '@tanstack/react-query';

export function invalidateUserSessions(
  cache: QueryClient,
  realm: string,
  userId: string,
) {
  cache.invalidateQueries({ queryKey: ['sessions', realm] });
  cache.invalidateQueries({ queryKey: ['userSessions', realm, userId] });
  cache.invalidateQueries({ queryKey: ['offlineSessions', realm, userId] });
}

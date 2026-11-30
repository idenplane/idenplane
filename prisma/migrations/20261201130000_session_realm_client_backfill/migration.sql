-- sessions.realm_id and sessions.client_id were added for continuous
-- verification, but no code wrote them: every OAuth session has
-- realm_id = '' and client_id NULL. The token endpoint writes both from
-- 0.17.0 on; this fills them in for the sessions that already exist.

-- The realm is the user's: a session belongs to one user, a user to one realm.
UPDATE "sessions" AS s
   SET "realm_id" = u."realm_id"
  FROM "users" AS u
 WHERE u."id" = s."user_id"
   AND s."realm_id" = '';

-- The client is the one its refresh tokens were issued to (refresh_tokens.
-- client_id, the OAuth client_id), but only where they name exactly one: a
-- refresh token is refreshed only by the client it was issued to, so a
-- session's tokens agree. A session whose tokens name no client (issued
-- before refresh tokens recorded one) or have none left (an impersonation
-- session) keeps NULL: nothing else records its client reliably.
UPDATE "sessions" AS s
   SET "client_id" = rt."client_id"
  FROM (
        SELECT "session_id", MIN("client_id") AS "client_id"
          FROM "refresh_tokens"
         WHERE "client_id" IS NOT NULL
         GROUP BY "session_id"
        HAVING COUNT(DISTINCT "client_id") = 1
       ) AS rt
 WHERE rt."session_id" = s."id"
   AND s."client_id" IS NULL;

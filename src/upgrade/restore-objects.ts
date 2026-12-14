// Use pg_catalog as the search path when rendering identifiers and argument
// types. pg_dump also renders signatures without public on its search path.
const publicObjects = `
  WITH objects (catalog, oid, kind, tag, identity, owner) AS (
    SELECT 'pg_class'::regclass, c.oid,
           CASE c.relkind
             WHEN 'v' THEN 'VIEW'
             WHEN 'm' THEN 'MATERIALIZED VIEW'
             WHEN 'S' THEN 'SEQUENCE'
             WHEN 'f' THEN 'FOREIGN TABLE'
             ELSE 'TABLE'
           END,
           c.relname::text, format('%I.%I', 'public', c.relname), c.relowner
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND c.relname <> 'upgrade_audit_log'
    UNION ALL
    SELECT 'pg_type'::regclass, t.oid,
           CASE WHEN t.typtype = 'd' THEN 'DOMAIN' ELSE 'TYPE' END,
           t.typname::text, format('%I.%I', 'public', t.typname), t.typowner
    FROM pg_type t LEFT JOIN pg_class c ON c.oid = t.typrelid
    WHERE t.typnamespace = 'public'::regnamespace
      AND (t.typrelid = 0 OR c.relkind = 'c')
    UNION ALL
    SELECT 'pg_proc'::regclass, p.oid,
           CASE WHEN p.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
           format('%s(%s)', p.proname, oidvectortypes(p.proargtypes)),
           format('%I.%I(%s)', 'public', p.proname, oidvectortypes(p.proargtypes)),
           p.proowner
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prokind IN ('f', 'p', 'w')
  ), public_objects AS (
    SELECT kind, tag, identity, owner
    FROM objects o
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_depend d
      WHERE d.classid = o.catalog AND d.objid = o.oid AND d.objsubid = 0
        AND d.deptype IN ('e', 'i')
    )
  )
`;

// An upgrade backup includes these objects, so pg_restore --clean will need
// ownership (including inherited role privileges) to replace them.
export const restorePermissionProblems = `
  ${publicObjects}
  SELECT 'The restore role needs USAGE and CREATE on schema public.'
  WHERE NOT has_schema_privilege('public', 'USAGE')
     OR NOT has_schema_privilege('public', 'CREATE')
  UNION ALL
  SELECT format('The restore role cannot drop %s %s.', kind, identity)
  FROM public_objects
  WHERE NOT pg_has_role(owner, 'USAGE')
    AND NOT (
      kind IN ('TABLE', 'VIEW', 'MATERIALIZED VIEW', 'SEQUENCE', 'FOREIGN TABLE')
      AND pg_has_role(
        (SELECT nspowner FROM pg_namespace WHERE nspname = 'public'), 'USAGE'
      )
    )
`;

/** Select the public-object TOC entries used to recognize archived objects. */
export function readRestoreInventory(toc: string): string[] {
  const entries = toc.split(/\r?\n/).flatMap((line) => {
    const entry =
      /^\d+;\s+\d+\s+\d+\s+((?:MATERIALIZED VIEW|FOREIGN TABLE|TABLE|VIEW|SEQUENCE|TYPE|DOMAIN|FUNCTION|PROCEDURE) public .+)$/.exec(
        line,
      );
    return entry ? [entry[1]] : [];
  });
  if (entries.length === 0) {
    throw new Error(
      'The backup archive contains no application schema objects.',
    );
  }
  if (
    entries.some((entry) => entry.startsWith('TABLE public upgrade_audit_log '))
  ) {
    throw new Error(
      'The backup archive includes upgrade_audit_log. Use an upgrade backup that excludes the live audit table.',
    );
  }
  return entries;
}

/** SQL prepended to the archive restore, in the same psql transaction. */
export function dropNewObjects(
  inventory: string[],
  lockTimeoutMs: number,
): string {
  // Base64 keeps identifiers from the archive out of the SQL grammar.
  const encoded = Buffer.from(JSON.stringify(inventory)).toString('base64');
  return `
BEGIN;
SET LOCAL lock_timeout = '${lockTimeoutMs}ms';
SET LOCAL search_path = pg_catalog;
DO $idenplane_restore$
DECLARE
  commands text[];
  deferred text[];
  command text;
  blocked text;
BEGIN
  ${publicObjects}
  SELECT array_agg(format('DROP %s IF EXISTS %s RESTRICT', o.kind, o.identity))
    INTO commands
  FROM public_objects o
  WHERE o.owner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(
        convert_from(decode('${encoded}', 'base64'), 'UTF8')::jsonb
      ) archived(entry)
      WHERE starts_with(archived.entry, o.kind || ' public ' || o.tag || ' ')
    );

  -- Retry dependencies between new objects in drop order. RESTRICT is
  -- deliberate: unrelated or archived objects can never be dropped by pruning.
  WHILE cardinality(commands) > 0 LOOP
    deferred := ARRAY[]::text[];
    FOREACH command IN ARRAY commands LOOP
      BEGIN
        EXECUTE command;
      EXCEPTION WHEN dependent_objects_still_exist THEN
        deferred := array_append(deferred, command);
        GET STACKED DIAGNOSTICS blocked = MESSAGE_TEXT;
      END;
    END LOOP;
    IF cardinality(deferred) = cardinality(commands) THEN
      RAISE EXCEPTION 'Could not remove objects added after the backup: %', blocked
        USING DETAIL = array_to_string(deferred, ', ');
    END IF;
    commands := deferred;
  END LOOP;
END;
$idenplane_restore$;
`;
}

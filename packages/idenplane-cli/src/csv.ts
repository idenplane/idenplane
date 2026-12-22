/**
 * Minimal CSV parser that handles quoted fields.
 * Returns an array of objects keyed by the header row.
 *
 * @param raw - Raw CSV text, with the first line treated as the header row.
 * @returns One object per data row, with all values trimmed. Returns `[]`
 * if there are fewer than two non-blank lines (no header, or header only).
 */
export function parseCsv(raw: string): Record<string, string>[] {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const fields = splitCsvLine(lines[i]);
    const obj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = (fields[j] ?? '').trim();
    }
    rows.push(obj);
  }

  return rows;
}

/** Convert a boolean column only when the importer requests it. */
export function parseCsvBoolean(field: string, value: string): boolean | undefined {
  switch (value.trim().toLowerCase()) {
    case '': return undefined;
    case 'true':
    case '1':
    case 'yes': return true;
    case 'false':
    case '0':
    case 'no': return false;
    default: throw new Error(`Invalid "${field}" field. Expected true, false, 1, 0, yes, no or an empty cell.`);
  }
}

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        // Escaped quote
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  fields.push(current);
  return fields;
}

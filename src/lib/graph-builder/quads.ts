export interface DkgQuad {
  subject: string;
  predicate: string;
  object: string;
  graph?: string;
}

export interface PlatformLink {
  anchor: string;
  predicate: string;
  namespace: string;
}

/** Emit a URI object edge from a row column value instead of a literal. */
export interface UriLink {
  column: string;
  predicate: string;
  targetNamespace: string;
}

function escapeLiteralText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function toLiteral(value: unknown): string {
  if (value instanceof Date) return `"${value.toISOString()}"`;
  if (typeof value === 'number' || typeof value === 'boolean') return `"${String(value)}"`;
  if (typeof value === 'object') {
    return `"${escapeLiteralText(JSON.stringify(value))}"`;
  }
  return `"${escapeLiteralText(String(value))}"`;
}

function toUri(anchor: string, namespace: string): string {
  return `${namespace.replace(/\/$/, '')}/${encodeURIComponent(anchor)}`;
}

/** Build N-Quads for one table row. Anchor column becomes the subject URI; other cells are literal objects. */
export function buildRowQuads(
  row: Record<string, unknown>,
  anchorColumn: string,
  namespace: string,
  predicateBase: string,
  platform?: PlatformLink,
  links?: UriLink[]
): DkgQuad[] {
  const anchor = String(row[anchorColumn] ?? '').trim();
  if (!anchor) throw new Error(`Missing anchor value for column ${anchorColumn}`);

  const subject = toUri(anchor, namespace);
  const quads: DkgQuad[] = [];
  const predBase = predicateBase.endsWith('/') ? predicateBase : `${predicateBase}/`;
  const linkColumns = new Set((links ?? []).map((l) => l.column));
  // Also skip literal columns whose predicate would collide with a URI link.
  const linkPredicates = new Set((links ?? []).map((l) => l.predicate));

  for (const [column, raw] of Object.entries(row)) {
    if (column === anchorColumn) continue;
    if (linkColumns.has(column)) continue;
    const predicate = `${predBase}${column}`;
    if (linkPredicates.has(predicate)) continue;
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      if (value === null || value === undefined || value === '') continue;
      quads.push({
        subject,
        predicate,
        object: toLiteral(value),
        graph: '',
      });
    }
  }

  for (const link of links ?? []) {
    const raw = row[link.column];
    if (raw === null || raw === undefined || raw === '') continue;
    const targetAnchor = String(raw).trim();
    if (!targetAnchor) continue;
    quads.push({
      subject,
      predicate: link.predicate,
      object: toUri(targetAnchor, link.targetNamespace),
      graph: '',
    });
  }

  if (platform && anchor !== platform.anchor) {
    quads.push({
      subject,
      predicate: platform.predicate,
      object: toUri(platform.anchor, platform.namespace),
      graph: '',
    });
  }

  return quads;
}

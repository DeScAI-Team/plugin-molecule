import { randomUUID } from 'node:crypto';
import type {
  ContextGraphSnapshot,
  EntityKaType,
  RawBinding,
  RawTriple,
  SnapshotCounts,
  SnapshotEdge,
  SnapshotEntity,
  SnapshotEntityType,
  SnapshotOptions,
  SnapshotView,
  SnapshotViewAlias,
} from './types.js';
import { SnapshotDkgClient, readDkgAuthToken } from './dkg-client.js';
import { graphBuilderConfig } from '../../config.js';
import { hashQuads, DEFAULT_VOLATILE_COLUMNS } from '../graph-builder/versioning.js';
import type { DkgQuad } from '../graph-builder/quads.js';

const NAMESPACE_ORG = graphBuilderConfig.orgsNamespace;
const NAMESPACE_LAB = 'https://descai.org/ontology/lab';
const NAMESPACE_IPNFT = graphBuilderConfig.ipnftsNamespace;
const NAMESPACE_FILE = 'https://descai.org/ontology/file';
const PREDICATE_BASE = graphBuilderConfig.orgsPredicateBase;

const PREDICATE_NAME = `${PREDICATE_BASE}name`;
const PREDICATE_TIMESTAMP = `${PREDICATE_BASE}timestamp`;

const EDGE_PREDICATES = new Map<string, string>([
  [`${PREDICATE_BASE}organization`, 'organization'],
  [`${PREDICATE_BASE}lab`, 'lab'],
  [`${PREDICATE_BASE}ipnft`, 'ipnft'],
  [`${PREDICATE_BASE}lab_ipnft`, 'lab_ipnft'],
  [`${PREDICATE_BASE}platform`, 'platform'],
]);

function normalizeView(view: string | null | undefined): SnapshotView {
  const aliasMap: Record<SnapshotViewAlias, SnapshotView> = {
    wm: 'working-memory',
    swm: 'shared-working-memory',
    vm: 'verifiable-memory',
  };

  const normalized = (view ?? 'verifiable-memory').trim().toLowerCase();
  if (normalized in aliasMap) {
    return aliasMap[normalized as SnapshotViewAlias];
  }
  if (
    normalized === 'working-memory' ||
    normalized === 'shared-working-memory' ||
    normalized === 'verifiable-memory'
  ) {
    return normalized as SnapshotView;
  }
  return 'verifiable-memory';
}

function parseTypes(
  raw: string | string[] | null | undefined,
  includeFiles: boolean | undefined
): SnapshotEntityType[] {
  if (!raw) {
    return includeFiles === true ? ['org', 'lab', 'ipnft', 'file'] : ['org', 'lab', 'ipnft'];
  }
  const rawString = Array.isArray(raw) ? raw.join(',') : raw;
  const values = rawString.split(',').map((v) => v.trim().toLowerCase() as SnapshotEntityType);
  if (values.includes('all')) return ['org', 'lab', 'ipnft', 'file'];
  const allowed = new Set<SnapshotEntityType>(['org', 'lab', 'ipnft', 'file']);
  const parsed = values.filter((v): v is SnapshotEntityType => allowed.has(v));
  if (includeFiles === true && !parsed.includes('file')) parsed.push('file');
  if (includeFiles === false) return parsed.filter((v) => v !== 'file');
  return parsed;
}

function includeFiles(types: SnapshotEntityType[]): boolean {
  return types.includes('file');
}

function parseIncludeFiles(raw: string | boolean | null | undefined): boolean | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'boolean') return raw;
  const value = raw.trim().toLowerCase();
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return undefined;
}

function parseIncludeTriples(raw: string | boolean | null | undefined): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'boolean') return raw;
  const value = raw.trim().toLowerCase();
  return value === 'true' || value === '1';
}

function classifySubject(subject: string): { kaType: EntityKaType; kaName: string } {
  const orgPrefix = `${NAMESPACE_ORG}/`;
  const labPrefix = `${NAMESPACE_LAB}/`;
  const ipnftPrefix = `${NAMESPACE_IPNFT}/`;
  const filePrefix = `${NAMESPACE_FILE}/`;

  if (subject.startsWith(orgPrefix)) {
    const anchor = decodeURIComponent(subject.slice(orgPrefix.length));
    return { kaType: 'Organization', kaName: `org-${anchor}` };
  }
  if (subject.startsWith(labPrefix)) {
    const anchor = decodeURIComponent(subject.slice(labPrefix.length));
    return { kaType: 'Lab', kaName: `lab-${anchor}` };
  }
  if (subject.startsWith(ipnftPrefix)) {
    const anchor = decodeURIComponent(subject.slice(ipnftPrefix.length));
    return { kaType: 'IPNFT', kaName: `ipnft-${anchor}` };
  }
  if (subject.startsWith(filePrefix)) {
    const anchor = decodeURIComponent(subject.slice(filePrefix.length));
    return { kaType: 'File', kaName: `file-${anchor}` };
  }
  return { kaType: 'Unknown', kaName: subject };
}

function isUri(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://') || value.startsWith('did:');
}

function isUriObject(value: string): boolean {
  return (
    value.startsWith('http://') ||
    value.startsWith('https://') ||
    value.startsWith('did:') ||
    value.startsWith('<')
  );
}

export function getTriplesForSubject(
  triples: RawTriple[] | undefined,
  subject: string
): RawTriple[] {
  return (triples ?? []).filter((t) => t.subject === subject);
}

/**
 * Deduplicate triples to the current assertion state:
 * - literal objects: keep the last value per (subject, predicate)
 * - URI objects (edges): keep all unique (subject, predicate, object) triples
 */
function dedupeCurrentTriples(triples: RawTriple[]): RawTriple[] {
  const lastLiteral = new Map<string, RawTriple>();
  const edgeSet = new Set<string>();
  const edges: RawTriple[] = [];

  for (const t of triples) {
    if (isUriObject(t.object)) {
      const key = `${t.subject}|${t.predicate}|${t.object}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push(t);
      }
    } else {
      lastLiteral.set(`${t.subject}|${t.predicate}`, t);
    }
  }

  return [...edges, ...lastLiteral.values()];
}

export function entityToQuads(
  entity: SnapshotEntity,
  allTriples: RawTriple[] | undefined,
  predicateBase: string = graphBuilderConfig.orgsPredicateBase,
  volatileColumns: string[] = DEFAULT_VOLATILE_COLUMNS
): DkgQuad[] {
  const entityTriples = dedupeCurrentTriples(getTriplesForSubject(allTriples, entity.subject));
  const quads: DkgQuad[] = entityTriples.map((t) => ({
    subject: t.subject,
    predicate: t.predicate,
    object: t.object,
    graph: '',
  }));
  return quads;
}

export function hashEntityTriples(
  entity: SnapshotEntity,
  allTriples: RawTriple[] | undefined,
  predicateBase: string = graphBuilderConfig.orgsPredicateBase,
  volatileColumns: string[] = DEFAULT_VOLATILE_COLUMNS
): string {
  const quads = entityToQuads(entity, allTriples, predicateBase, volatileColumns);
  return hashQuads(quads, predicateBase, volatileColumns);
}

export function allEntities(snapshot: ContextGraphSnapshot): SnapshotEntity[] {
  return [
    ...snapshot.organizations,
    ...snapshot.labs,
    ...snapshot.ipnfts,
    ...snapshot.files,
  ];
}

function unquoteLiteral(value: string): unknown {
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  if (value.startsWith('<') && value.endsWith('>')) {
    return value.slice(1, -1);
  }
  return value;
}

function buildNamespaceFilter(types: SnapshotEntityType[]): string {
  const namespaces: string[] = [];
  if (types.includes('org')) namespaces.push(NAMESPACE_ORG);
  if (types.includes('lab')) namespaces.push(NAMESPACE_LAB);
  if (types.includes('ipnft')) namespaces.push(NAMESPACE_IPNFT);
  if (types.includes('file')) namespaces.push(NAMESPACE_FILE);

  if (namespaces.length === 0) return '';

  const filters = namespaces
    .map((ns) => `STRSTARTS(STR(?s), "${ns}")`)
    .join(' || ');
  return `FILTER(${filters})`;
}

function buildSparql(types: SnapshotEntityType[]): string {
  const filter = buildNamespaceFilter(types);
  const base = `SELECT ?s ?p ?o WHERE { ?s ?p ?o ${filter} }`;
  return base;
}

type EntityBucket = 'organizations' | 'labs' | 'ipnfts' | 'files';

function bucketForType(kaType: EntityKaType): EntityBucket | null {
  switch (kaType) {
    case 'Organization':
      return 'organizations';
    case 'Lab':
      return 'labs';
    case 'IPNFT':
      return 'ipnfts';
    case 'File':
      return 'files';
    default:
      return null;
  }
}

function incrementCount(counts: SnapshotCounts, bucket: EntityBucket | null): void {
  if (bucket) {
    counts[bucket] += 1;
  } else {
    counts.unknown += 1;
  }
}

function pushEntity(snapshot: ContextGraphSnapshot, entity: SnapshotEntity): void {
  const bucket = bucketForType(entity.kaType);
  if (bucket) {
    snapshot[bucket].push(entity);
  }
}

function isIncludedType(kaType: EntityKaType, options: SnapshotOptions): boolean {
  switch (kaType) {
    case 'Organization':
      return options.types.includes('org');
    case 'Lab':
      return options.types.includes('lab');
    case 'IPNFT':
      return options.types.includes('ipnft');
    case 'File':
      return options.includeFiles;
    default:
      return false;
  }
}

function makeEntity(
  subject: string,
  typeInfo: { kaType: EntityKaType; kaName: string },
  properties: Record<string, unknown>
): SnapshotEntity {
  const name = typeof properties.name === 'string' ? (properties.name as string) : null;
  const publishedAt = typeof properties.timestamp === 'string' ? (properties.timestamp as string) : null;
  return {
    kaType: typeInfo.kaType,
    kaName: typeInfo.kaName,
    subject,
    ual: null,
    name,
    publishedAt,
    lifecycleStatus: null,
    properties,
  };
}

async function enrichEntities(
  client: SnapshotDkgClient,
  entities: SnapshotEntity[],
  contextGraphId: string,
  agentAddress: string | undefined,
  concurrency: number
): Promise<void> {
  async function enrichOne(entity: SnapshotEntity): Promise<void> {
    try {
      const status = await client.getKnowledgeAssetStatus(contextGraphId, entity.kaName, agentAddress);
      if (status.exists) {
        entity.ual = status.ual ?? null;
        entity.lifecycleStatus = status.lifecycleStatus ?? status.status ?? null;
      }
    } catch {
      // Leave UAL/status null on individual failures so the snapshot remains usable.
    }
  }

  for (let i = 0; i < entities.length; i += concurrency) {
    const batch = entities.slice(i, i + concurrency);
    await Promise.all(batch.map(enrichOne));
  }
}

export interface BuildSnapshotInput {
  contextGraphId?: string;
  view?: string;
  types?: string | string[];
  includeUals?: string | boolean;
  includeFiles?: string | boolean;
  includeTriples?: string | boolean;
  agentAddress?: string;
}

export interface SnapshotConfig {
  dkgApiUrl: string;
  dkgAuthTokenPath: string;
  defaultContextGraphId: string;
  defaultAgentAddress?: string;
  ualEnrichConcurrency?: number;
}

export async function buildContextGraphSnapshot(
  input: BuildSnapshotInput,
  config: SnapshotConfig
): Promise<ContextGraphSnapshot> {
  const token = readDkgAuthToken(config.dkgAuthTokenPath);
  if (!token) {
    throw new Error(`DKG auth token not found at ${config.dkgAuthTokenPath}`);
  }

  const contextGraphId = input.contextGraphId && input.contextGraphId.trim()
    ? input.contextGraphId.trim()
    : config.defaultContextGraphId;
  const view = normalizeView(input.view);
  const includeFilesRaw = parseIncludeFiles(input.includeFiles);
  const types = parseTypes(input.types, includeFilesRaw);
  const includeUals =
    typeof input.includeUals === 'boolean'
      ? input.includeUals
      : input.includeUals !== 'false';
  const includeFilesFlag = includeFiles(types);
  const includeTriplesFlag = parseIncludeTriples(input.includeTriples);
  const agentAddress = input.agentAddress && input.agentAddress.trim()
    ? input.agentAddress.trim()
    : config.defaultAgentAddress;

  const options: SnapshotOptions = {
    contextGraphId,
    view,
    agentAddress,
    types,
    includeUals,
    includeFiles: includeFilesFlag,
    includeTriples: includeTriplesFlag,
  };

  const client = new SnapshotDkgClient(config.dkgApiUrl, token);
  const sparql = buildSparql(types);

  const queryBody: Parameters<SnapshotDkgClient['query']>[0] = {
    sparql,
    contextGraphId,
    view,
  };
  if (agentAddress) {
    queryBody.agentAddress = agentAddress;
  }

  const response = await client.query(queryBody);
  const bindings = response.result?.bindings ?? [];

  const nodes = new Map<string, SnapshotEntity>();
  const edges: SnapshotEdge[] = [];
  const triples: RawTriple[] = includeTriplesFlag ? [] : undefined as unknown as RawTriple[];
  const counts: ContextGraphSnapshot['counts'] = {
    organizations: 0,
    labs: 0,
    ipnfts: 0,
    files: 0,
    edges: 0,
    unknown: 0,
  };

  for (const raw of bindings as unknown as RawBinding[]) {
    const subject = raw.s;
    const predicate = raw.p;
    const object = raw.o;

    if (!subject || !predicate || object === undefined) continue;

    if (includeTriplesFlag) {
      triples.push({ subject, predicate, object });
    }

    const typeInfo = classifySubject(subject);
    if (!isIncludedType(typeInfo.kaType, options)) continue;

    const edgeName = EDGE_PREDICATES.get(predicate);
    if (edgeName && isUri(object)) {
      edges.push({
        from: subject,
        predicate,
        predicateName: edgeName,
        to: object,
      });
      counts.edges += 1;
      continue;
    }

    let node = nodes.get(subject);
    if (!node) {
      node = makeEntity(subject, typeInfo, {});
      nodes.set(subject, node);
      incrementCount(counts, bucketForType(typeInfo.kaType));
    }

    const propertyName = predicate === PREDICATE_NAME ? 'name' : predicate.slice(PREDICATE_BASE.length);
    if (!propertyName) continue;

    const value = unquoteLiteral(object);
    node.properties[propertyName] = value;

    if (predicate === PREDICATE_NAME && typeof value === 'string') {
      node.name = value;
    }
    if (predicate === PREDICATE_TIMESTAMP && typeof value === 'string') {
      node.publishedAt = value;
    }
  }

  const allEntities = Array.from(nodes.values());
  if (includeUals) {
    await enrichEntities(
      client,
      allEntities,
      contextGraphId,
      agentAddress,
      config.ualEnrichConcurrency ?? 8
    );
  }

  const snapshot: ContextGraphSnapshot = {
    snapshotId: randomUUID(),
    capturedAt: new Date().toISOString(),
    contextGraphId,
    view,
    counts,
    organizations: [],
    labs: [],
    ipnfts: [],
    files: [],
    edges,
  };

  if (includeTriplesFlag) {
    snapshot.triples = triples;
  }

  for (const entity of allEntities) {
    pushEntity(snapshot, entity);
  }

  return snapshot;
}

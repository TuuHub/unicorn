// Epoch-invalidated per-tenant in-memory read cache (zero extra databases,
// WeakMap-keyed by D1Database so closed/evicted tenant handles GC cleanly).
//
// Cross-request epoch caching is ONLY enabled for single-process local SQLite
// handles wrapped by `wrapSqliteD1()` (where every write flows through the same
// process and bumps the epoch synchronously). On raw Cloudflare D1 (multi-isolate
// Workers where Scheduler DO and HTTP isolates share D1), `canCacheAcrossRequests`
// returns false so isolates never serve stale data written by another isolate.
//
// Three monotonic epochs separate hot write frequencies cleanly:
// - dataEpoch:     bumped on any item/change/brief/plan/settings/memory/tool/
//                  credential/notification/board mutation (NOT routine tool activity logs)
// - memoryEpoch:   bumped on agent_notes writes or kind='memory' activity rows
// - activityEpoch: bumped on every write including activity_log tool/sync rows

export interface CachedPanelPage {
  epoch: string;
  minute: number;
  bytes: Uint8Array;
  etag: string;
  csp: string;
  sessionScope?: string;
}

export interface CachedBootstrap {
  key: string;
  epoch: string;
  minute: number;
  json: string;
  etag: string;
}

export interface CachedJsonEntry {
  epoch: string;
  minute: number;
  json: string;
  etag: string;
}

export interface TenantCache {
  dataEpoch: number;
  memoryEpoch: number;
  activityEpoch: number;
  settings?: { epoch: number; value: unknown };
  memoryViews?: { epoch: number; views: unknown[] };
  memoryFeedback?: { epoch: number; feedback: unknown };
  nudge?: { epoch: number; minute: number; text: string };
  unreadBriefs?: { epoch: number; count: number };
  courseMeta?: { epoch: number; identities: unknown[]; relations: unknown[] };
  compiledUserTools?: { epoch: number; value: unknown };
  cjkOverflow?: { epoch: number; hasOverflow: boolean };
  deadlineSay?: { epoch: number; marks: unknown; rules: unknown };
  syncFreshnessSources?: { epoch: number; sources: unknown[] };
  failingSyncSources?: { epoch: number; sources: unknown[] };
  bootstrap?: CachedBootstrap;
  unitApis: Map<string, CachedJsonEntry>;
  panelPages: Map<string, CachedPanelPage>;
}

const PANEL_PAGE_CACHE_LIMIT = 32;
const UNIT_API_CACHE_LIMIT = 32;
const caches = new WeakMap<D1Database, TenantCache>();
const localSqliteDbs = new WeakSet<D1Database>();

/** Marks a D1Database handle as single-process local SQLite (safe for cross-request caching). */
export function markLocalSqliteDb(db: D1Database): void {
  localSqliteDbs.add(db);
}

/** True only when all writes to `db` flow through this single process (`wrapSqliteD1`). */
export function canCacheAcrossRequests(db: D1Database): boolean {
  return localSqliteDbs.has(db);
}

export function getTenantCache(db: D1Database): TenantCache {
  let state = caches.get(db);
  if (!state) {
    state = {
      dataEpoch: 1,
      memoryEpoch: 1,
      activityEpoch: 1,
      unitApis: new Map(),
      panelPages: new Map(),
    };
    caches.set(db, state);
  }
  return state;
}

export function getDataEpoch(db: D1Database): number {
  return getTenantCache(db).dataEpoch;
}

export function getBootstrapEpoch(db: D1Database): string {
  const tc = getTenantCache(db);
  return `${tc.dataEpoch}:${tc.memoryEpoch}:${tc.activityEpoch}`;
}

/** Bumps dataEpoch + activityEpoch (and optionally memoryEpoch). */
export function bumpDataEpoch(db: D1Database, includeMemory = false): void {
  const state = caches.get(db);
  if (!state) return;
  state.dataEpoch += 1;
  state.activityEpoch += 1;
  if (includeMemory) {
    state.memoryEpoch += 1;
  }
}

/** Bumps memoryEpoch + dataEpoch + activityEpoch (agent_notes or memory undo writes). */
export function bumpMemoryEpoch(db: D1Database): void {
  const state = caches.get(db);
  if (!state) return;
  state.memoryEpoch += 1;
  state.dataEpoch += 1;
  state.activityEpoch += 1;
}

/** Bumps activityEpoch only (and memoryEpoch if the logged event is kind='memory'). */
export function bumpActivityEpoch(db: D1Database, isMemoryEvent = false): void {
  const state = caches.get(db);
  if (!state) return;
  state.activityEpoch += 1;
  if (isMemoryEvent) {
    state.memoryEpoch += 1;
  }
}

/** Bumps every epoch unconditionally (e.g. schema/exec writes). */
export function bumpAllEpochs(db: D1Database): void {
  const state = caches.get(db);
  if (!state) return;
  state.dataEpoch += 1;
  state.memoryEpoch += 1;
  state.activityEpoch += 1;
}

export function getCachedPanelPage(
  db: D1Database,
  key: string,
  epoch: string,
  minute: number,
): CachedPanelPage | null {
  if (!canCacheAcrossRequests(db)) return null;
  const state = caches.get(db);
  if (!state) return null;
  const hit = state.panelPages.get(key);
  if (!hit || hit.epoch !== epoch || hit.minute !== minute) {
    if (hit) state.panelPages.delete(key);
    return null;
  }
  // LRU promote
  state.panelPages.delete(key);
  state.panelPages.set(key, hit);
  return hit;
}

export function setCachedPanelPage(db: D1Database, key: string, entry: CachedPanelPage): void {
  if (!canCacheAcrossRequests(db)) return;
  const state = getTenantCache(db);
  if (state.panelPages.has(key)) {
    state.panelPages.delete(key);
  } else if (state.panelPages.size >= PANEL_PAGE_CACHE_LIMIT) {
    const oldest = state.panelPages.keys().next().value;
    if (oldest !== undefined) state.panelPages.delete(oldest);
  }
  state.panelPages.set(key, entry);
}

export function getCachedBootstrap(
  db: D1Database,
  key: string,
  epoch: string,
  minute: number,
): CachedBootstrap | null {
  if (!canCacheAcrossRequests(db)) return null;
  const state = caches.get(db);
  if (!state?.bootstrap) return null;
  const hit = state.bootstrap;
  if (hit.key !== key || hit.epoch !== epoch || hit.minute !== minute) {
    return null;
  }
  return hit;
}

export function setCachedBootstrap(db: D1Database, entry: CachedBootstrap): void {
  if (!canCacheAcrossRequests(db)) return;
  const state = getTenantCache(db);
  state.bootstrap = entry;
}

export function getCachedUnitApi(
  db: D1Database,
  key: string,
  epoch: string,
  minute: number,
): CachedJsonEntry | null {
  if (!canCacheAcrossRequests(db)) return null;
  const state = caches.get(db);
  if (!state) return null;
  const hit = state.unitApis.get(key);
  if (!hit || hit.epoch !== epoch || hit.minute !== minute) {
    if (hit) state.unitApis.delete(key);
    return null;
  }
  state.unitApis.delete(key);
  state.unitApis.set(key, hit);
  return hit;
}

export function setCachedUnitApi(db: D1Database, key: string, entry: CachedJsonEntry): void {
  if (!canCacheAcrossRequests(db)) return;
  const state = getTenantCache(db);
  if (state.unitApis.has(key)) {
    state.unitApis.delete(key);
  } else if (state.unitApis.size >= UNIT_API_CACHE_LIMIT) {
    const oldest = state.unitApis.keys().next().value;
    if (oldest !== undefined) state.unitApis.delete(oldest);
  }
  state.unitApis.set(key, entry);
}

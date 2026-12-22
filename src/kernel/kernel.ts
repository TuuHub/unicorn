import { canonicalJson, computeContentHash, sortFacets } from "./item-fields";
import { isStaffAuthored } from "./staff-roles";
import type {
  ChangeType,
  CommitMutation,
  Facet,
  IngestResult,
  ItemEvent,
  ItemHashEntry,
  ItemInput,
  ItemStore,
  JsonValue,
  StoredItem,
} from "./types";

// A capability name matching this counts as a grade change regardless of its
// primitive (a numeric mark, a letter grade, a released/withheld state).
const GRADE_CAPABILITY_PATTERN = /grade|mark|score/i;

function compositeKey(source: string, id: string): string {
  return `${source}\u0000${id}`;
}

export class Kernel {
  constructor(
    private readonly store: ItemStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** `baseline`: the first read of a site. What it finds was there before unicorn, so none of it is a change. */
  async ingest(items: ItemInput[], options: { baseline?: boolean } = {}): Promise<IngestResult> {
    validateBatch(items);
    const result: IngestResult = { created: 0, updated: 0, unchanged: 0, events: [] };
    if (items.length === 0) {
      return result;
    }

    const normalized: ItemInput[] = new Array(items.length);
    const hashes: string[] = new Array(items.length);
    const keys: Array<{ source: string; itemId: string }> = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = normalizeItem(items[i]!);
      normalized[i] = item;
      hashes[i] = computeContentHash(item, item.facets);
      keys[i] = { source: item.source, itemId: item.id };
    }

    const existingMap = new Map<string, StoredItem>();
    let hashMap: Map<string, ItemHashEntry> | null = null;

    if (this.store.findHashes && this.store.findMany) {
      hashMap = await this.store.findHashes(keys);
      const toHydrate: Array<{ source: string; itemId: string }> = [];
      for (let i = 0; i < normalized.length; i++) {
        const input = normalized[i]!;
        const entry = hashMap.get(compositeKey(input.source, input.id));
        if (!entry) {
          continue;
        }
        // Fast-path: active item whose stored content_hash matches incoming
        // content — skip loading body, raw_json, and facets completely.
        if (!entry.archivedAt && entry.contentHash && entry.contentHash === hashes[i]) {
          continue;
        }
        toHydrate.push(keys[i]!);
      }
      if (toHydrate.length > 0) {
        const hydrated = await this.store.findMany(toHydrate);
        for (const item of hydrated) {
          existingMap.set(compositeKey(item.source, item.id), normalizeStoredItem(item));
        }
      }
    } else if (this.store.findMany) {
      const hydrated = await this.store.findMany(keys);
      for (const item of hydrated) {
        existingMap.set(compositeKey(item.source, item.id), normalizeStoredItem(item));
      }
    } else {
      for (const input of normalized) {
        const stored = await this.store.find(input.source, input.id);
        if (stored) {
          existingMap.set(compositeKey(input.source, input.id), normalizeStoredItem(stored));
        }
      }
    }

    const mutations: CommitMutation[] = [];

    for (let i = 0; i < normalized.length; i++) {
      const input = normalized[i]!;
      const hash = hashes[i]!;
      const key = compositeKey(input.source, input.id);

      if (hashMap) {
        const entry = hashMap.get(key);
        if (entry && !entry.archivedAt && entry.contentHash && entry.contentHash === hash) {
          result.unchanged += 1;
          continue;
        }
      }

      const existing = existingMap.get(key) ?? null;
      const existingTopic = hashMap?.get(key)?.topic ?? null;
      if (existing) {
        const wasArchived = Boolean(existing.archivedAt);
        const contentUnchanged =
          (Boolean(existing.contentHash) && existing.contentHash === hash) ||
          equal(existingContent(existing), input);

        if (contentUnchanged) {
          if (wasArchived) {
            const event = restoredEvent(input, this.now().toISOString());
            mutations.push({
              item: { ...existing, archivedAt: undefined },
              events: [event],
              contentHash: hash,
              topic: existingTopic,
            });
            result.events.push(event);
          } else if (this.store.commitBatch && (existing.contentHash === "" || existing.contentHash === null)) {
            mutations.push({
              item: existing,
              events: [],
              contentHash: hash,
              topic: existingTopic,
              backfillOnly: true,
            });
          }
          result.unchanged += 1;
          continue;
        }

        const updatedAt = this.now().toISOString();
        const events = diffEvents(existing, input, updatedAt);
        if (wasArchived) {
          events.unshift(restoredEvent(input, updatedAt));
        }
        mutations.push({
          item: { ...input, createdAt: existing.createdAt, updatedAt },
          events,
          contentHash: hash,
          topic: existingTopic,
        });
        result.updated += 1;
        result.events.push(...events);
        continue;
      }

      const createdAt = this.now().toISOString();
      const item: StoredItem = { ...input, createdAt, updatedAt: createdAt };
      const events = options.baseline ? [] : [creationEvent(input, createdAt)];
      mutations.push({ item, events, contentHash: hash, isNew: true });
      result.created += 1;
      result.events.push(...events);
    }

    if (mutations.length > 0) {
      if (this.store.commitBatch) {
        await this.store.commitBatch(mutations);
      } else {
        for (const mutation of mutations) {
          if (mutation.backfillOnly) {
            continue;
          }
          await this.store.commit(mutation.item, mutation.events);
        }
      }
    }

    return result;
  }
}

export class InvalidItemError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "InvalidItemError";
  }
}

function validateBatch(items: ItemInput[]): void {
  const keys = new Set<string>();
  for (const item of items) {
    if (!item.source.trim() || !item.id.trim() || !item.kind.trim() || !item.title.trim()) {
      throw new InvalidItemError("invalid_item", "Item source, id, kind, and title are required.");
    }
    if (!isTimestamp(item.timestamp)) {
      throw new InvalidItemError("invalid_timestamp", "Item timestamp must be an ISO timestamp.");
    }

    const key = `${item.source}:${item.id}`;
    if (keys.has(key)) {
      throw new InvalidItemError("duplicate_item", `Batch contains duplicate item ${key}.`);
    }
    keys.add(key);

    const facetTypes = new Set<string>();
    for (const facet of item.facets) {
      if (!facet.type.trim() || facetTypes.has(facet.type)) {
        throw new InvalidItemError("invalid_facet", `Item ${key} has an empty or duplicate facet type.`);
      }
      facetTypes.add(facet.type);

      for (const capability of facet.capabilities) {
        if (!capability.name.trim() || !capability.field.trim() || !(capability.field in facet.data)) {
          throw new InvalidItemError("invalid_capability", `Facet ${facet.type} has an invalid capability binding.`);
        }
        if (!validPrimitiveValue(capability.primitive, facet.data[capability.field])) {
          throw new InvalidItemError(
            "invalid_capability_value",
            `Capability ${capability.name} has a value incompatible with ${capability.primitive}.`,
          );
        }
      }
    }
  }
}

function validPrimitiveValue(primitive: string, value: JsonValue | undefined): boolean {
  switch (primitive) {
    case "temporal":
      return typeof value === "string" && isTimestamp(value);
    case "state":
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
    case "relation":
    case "actor":
      return typeof value === "string" && value.length > 0;
    case "scalar":
      return typeof value === "number" && Number.isFinite(value);
    default:
      return false;
  }
}

function isTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));
}

// A fresh item is `item.added`, unless the author is teaching staff — then it
// is `notice.posted` (topic is left null until the triage routine assigns
// one; see ADR-0034/0036).
function creationEvent(input: ItemInput, createdAt: string): ItemEvent {
  const type: ChangeType = isStaffAuthored(input.facets) ? "notice.posted" : "item.added";
  return baseEvent(input, type, createdAt);
}

function restoredEvent(input: ItemInput, createdAt: string): ItemEvent {
  return baseEvent(input, "item.restored", createdAt);
}

function baseEvent(
  input: ItemInput,
  type: ChangeType,
  createdAt: string,
  extra: Partial<Pick<ItemEvent, "field" | "before" | "after" | "topic">> = {},
): ItemEvent {
  return {
    type,
    source: input.source,
    itemId: input.id,
    kind: input.kind,
    title: input.title,
    url: input.url ?? null,
    topic: extra.topic ?? null,
    field: extra.field ?? null,
    before: extra.before ?? null,
    after: extra.after ?? null,
    createdAt,
  };
}

// The feed is typed by what a student would ask about, not by which column
// changed: a moved deadline, a released grade, or edited prose are events; a
// view-count tick, a relation, an actor, or a raw-only source change are not
// (the item still updates in the store — see diffEvents' caller).
function diffEvents(existing: StoredItem, input: ItemInput, createdAt: string): ItemEvent[] {
  const events: ItemEvent[] = [...diffCapabilities(existing, input, createdAt)];

  const titleChanged = existing.title !== input.title;
  const bodyChanged = (existing.body ?? "") !== (input.body ?? "");
  if (titleChanged || bodyChanged) {
    events.push(
      baseEvent(input, "content.changed", createdAt, {
        before: { title: existing.title, body: existing.body ?? null },
        after: { title: input.title, body: input.body ?? null },
      }),
    );
  }

  return events;
}

function diffCapabilities(existing: StoredItem, input: ItemInput, createdAt: string): ItemEvent[] {
  const previous = capabilityValues(existing.facets);
  const next = capabilityValues(input.facets);
  const events: ItemEvent[] = [];

  for (const key of [...new Set([...previous.keys(), ...next.keys()])].sort()) {
    const before = previous.get(key);
    const after = next.get(key);
    if (equal(before?.value, after?.value)) {
      continue;
    }

    const binding = after ?? before!;
    const type = changeTypeForCapability(binding.capability, binding.primitive);
    if (!type) {
      // relation / actor / scalar changes are not news (ADR-0036) — the item
      // still updates in the store, just with no event.
      continue;
    }
    events.push(
      baseEvent(input, type, createdAt, {
        field: binding.capability,
        before: before?.value ?? null,
        after: after?.value ?? null,
      }),
    );
  }

  return events;
}

// Order matters: a grade-shaped capability name wins regardless of primitive
// (ADR-0036), then temporal, then other state capabilities. Relation, actor
// and scalar capabilities that are not grade-shaped produce no event.
function changeTypeForCapability(capabilityName: string, primitive: string): ChangeType | null {
  if (GRADE_CAPABILITY_PATTERN.test(capabilityName)) {
    return "grade.changed";
  }
  if (primitive === "temporal") {
    return "deadline.changed";
  }
  if (primitive === "state") {
    return "state.changed";
  }
  return null;
}

interface BoundCapabilityValue {
  primitive: string;
  capability: string;
  facetType: string;
  field: string;
  value: JsonValue;
}

function capabilityValues(facets: Facet[]): Map<string, BoundCapabilityValue> {
  const values = new Map<string, BoundCapabilityValue>();
  for (const facet of facets) {
    for (const binding of facet.capabilities) {
      const key = `${facet.type}:${binding.name}:${binding.primitive}:${binding.field}`;
      values.set(key, {
        primitive: binding.primitive,
        capability: binding.name,
        facetType: facet.type,
        field: binding.field,
        value: facet.data[binding.field]!,
      });
    }
  }
  return values;
}

function existingContent(item: StoredItem): ItemInput {
  const { archivedAt: _archivedAt, createdAt: _createdAt, updatedAt: _updatedAt, contentHash: _contentHash, ...content } = item;
  return content;
}

function normalizeStoredItem(item: StoredItem): StoredItem {
  return {
    ...normalizeItem(existingContent(item)),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.archivedAt ? { archivedAt: item.archivedAt } : {}),
    ...(item.contentHash !== undefined ? { contentHash: item.contentHash } : {}),
  };
}

function normalizeItem(item: ItemInput): ItemInput {
  return {
    ...item,
    facets: sortFacets(item.facets),
  };
}

function equal(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  return canonicalJson(left) === canonicalJson(right);
}

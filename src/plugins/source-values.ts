import type { JsonValue } from "../kernel/types";

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
}

export function asOptionalNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

export function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

// Fast JSON sanitizer equivalent to JSON.parse(JSON.stringify(value)) without
// serializing and re-parsing already-plain JSON payloads from response.json().
export function toJson(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "object") {
    const withToJson = value as { toJSON?: unknown };
    if (typeof withToJson.toJSON === "function") {
      return toJson((withToJson.toJSON as () => unknown)());
    }
    if (Array.isArray(value)) {
      let dirty = false;
      for (let i = 0; i < value.length; i++) {
        const el = value[i];
        const norm = el === undefined || typeof el === "function" || typeof el === "symbol" ? null : toJson(el);
        if (norm !== el) {
          dirty = true;
          const copy: JsonValue[] = value.slice(0, i) as JsonValue[];
          copy.push(norm);
          for (let j = i + 1; j < value.length; j++) {
            const next = value[j];
            copy.push(next === undefined || typeof next === "function" || typeof next === "symbol" ? null : toJson(next));
          }
          return copy;
        }
      }
      return dirty ? (value as JsonValue) : (value as JsonValue);
    }
    const proto = Object.getPrototypeOf(value);
    const plain = proto === Object.prototype || proto === null;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    let copy: Record<string, JsonValue> | null = plain ? null : {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      const v = record[k];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") {
        if (!copy) {
          copy = {};
          for (let j = 0; j < i; j++) {
            const prevKey = keys[j]!;
            copy[prevKey] = record[prevKey] as JsonValue;
          }
        }
        continue;
      }
      const norm = toJson(v);
      if (copy) {
        copy[k] = norm;
      } else if (norm !== v) {
        copy = {};
        for (let j = 0; j < i; j++) {
          const prevKey = keys[j]!;
          copy[prevKey] = record[prevKey] as JsonValue;
        }
        copy[k] = norm;
      }
    }
    return copy ?? (record as JsonValue);
  }
  return null;
}

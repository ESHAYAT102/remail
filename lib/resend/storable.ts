/**
 * Postgres rejects NUL in text and unpaired surrogates in jsonb. Either would
 * make the same message fail on every delivery or retry, so drop them first.
 */
export function storable<T>(value: T): T;
export function storable(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll("\u0000", "").toWellFormed();
  if (Array.isArray(value)) return value.map((item) => storable(item));
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [storable(key), storable(item)]),
    );
  }
  return value;
}

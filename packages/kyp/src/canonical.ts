/**
 * Canonical JSON for KYP (spec 4.4): RFC 8785 (JCS) restricted to what a KYP
 * document may contain. Strings, booleans, safe integers, arrays and plain
 * objects are accepted; anything else throws, so a float or a `null` can never
 * be signed by accident. So does text that is not Unicode: half of a surrogate
 * pair has no UTF-8 form, and an encoder would quietly replace it, giving two
 * different strings the same hash.
 */
export function canonicalize(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(unicode(value));
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError("KYP documents carry integers only; amounts are decimal strings");
    }
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isPlainObject(value)) {
    // JCS sorts by UTF-16 code units, which is the default JavaScript sort.
    const members = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(unicode(key))}:${canonicalize(value[key])}`);
    return `{${members.join(",")}}`;
  }
  throw new TypeError(`value of type ${value === null ? "null" : typeof value} is not allowed`);
}

/** True when `text` holds no unpaired surrogate, so that it has exactly one UTF-8 form. */
export function isUnicode(text: string): boolean {
  return !/\p{Surrogate}/u.test(text);
}

function unicode(text: string): string {
  if (!isUnicode(text)) throw new TypeError("text with an unpaired surrogate has no canonical form");
  return text;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

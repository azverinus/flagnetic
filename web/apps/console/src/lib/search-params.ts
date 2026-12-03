import { defaultStringifySearch } from "@tanstack/react-router";

type Scalar = string | number | boolean;

function isScalar(value: unknown): value is Scalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** One value as the router's own serializer writes it, so it reads back as it was. */
function written(value: unknown): string {
  return new URLSearchParams(defaultStringifySearch({ value }).slice(1)).get("value") ?? "";
}

/**
 * The router's serializer, except that a list of plain values is written
 * as the parameter repeated (`?type=string&type=json`) rather than as one
 * JSON array. A facet that takes several values then reads in the address
 * the way the API takes it, and a single value is the plain parameter. The
 * router's parser already reads a repeated parameter as a list, and still
 * reads an address written before as a JSON array.
 */
export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined) continue;
    if (Array.isArray(value) && value.length !== 1 && value.every(isScalar)) {
      // The parser reads a repeated parameter's values as they stand, a
      // number-like one as a number, so each is written as its plain text.
      for (const item of value) params.append(key, String(item));
    } else if (Array.isArray(value) && value.length === 1 && isScalar(value[0])) {
      // A list of one reads back as a single value, which the parser also
      // tries as JSON: written as the router writes a single value, a text
      // such as "null" or "1e3" then reads back as that text.
      params.append(key, written(value[0]));
    } else {
      params.append(key, written(value));
    }
  }
  const out = params.toString();
  return out ? `?${out}` : "";
}

/**
 * The values a search parameter holds, whether it came as one value or
 * repeated: the router reads a number-like or boolean-like value as a
 * number or a boolean, so each is read back as the text it was.
 */
export function valuesOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list.filter(isScalar).map(String);
}

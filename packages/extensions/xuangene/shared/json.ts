// External payloads enter here and leave as the JSON model. Callers branch on
// domain fields; nothing downstream narrows an unparsed representation.
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonRow = { [key: string]: JsonValue };

export const isJsonRow = (value: JsonValue | undefined): value is JsonRow => (
  value !== null &&
  value !== undefined &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype
);

export const isJsonText = (value: JsonValue | undefined): value is string => String(value) === value;

export const isJsonNumber = (value: JsonValue | undefined): value is number => (
  Number(value) === value && Number.isFinite(Number(value))
);

export const jsonRow = (value: JsonValue | undefined): JsonRow | null => (isJsonRow(value) ? value : null);
export const jsonText = (value: JsonValue | undefined): string | null => (isJsonText(value) ? value : null);
export const jsonNumber = (value: JsonValue | undefined): number | null => (isJsonNumber(value) ? value : null);
export const jsonArray = (value: JsonValue | undefined): JsonValue[] | null => (Array.isArray(value) ? value : null);

export const parseJson = (text: string): JsonValue | null => {
  try {
    // SAFETY: JSON.parse only produces JSON values; the return type is that model.
    return JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
};

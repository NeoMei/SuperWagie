export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonRow = { [key: string]: JsonValue };

export const isJsonRow = (value: JsonValue | undefined): value is JsonRow => (
  value !== null
  && value !== undefined
  && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype
);

export const jsonRow = (value: JsonValue | undefined): JsonRow | null => (isJsonRow(value) ? value : null);
export const jsonText = (value: JsonValue | undefined): string | null => (String(value) === value ? value : null);
export const jsonNumber = (value: JsonValue | undefined): number | null => (
  Number(value) === value && Number.isFinite(Number(value)) ? value : null
);
export const jsonBool = (value: JsonValue | undefined): boolean | null => (
  value === true || value === false ? value : null
);
export const jsonArray = (value: JsonValue | undefined): JsonValue[] | null => (
  Array.isArray(value) ? value : null
);

export const parseJson = (text: string): JsonValue | null => {
  try {
    // SAFETY: JSON.parse returns standard JSON values represented by JsonValue.
    return JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
};

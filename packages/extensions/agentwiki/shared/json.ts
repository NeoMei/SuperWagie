// External JSON payloads enter here and leave as the JsonValue model.
// Downstream code reads typed fields via helpers rather than narrowing raw values.
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonRow = { [key: string]: JsonValue };
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const isJsonRow = (value: JsonValue | undefined): value is JsonRow => (
  value !== null
  && value !== undefined
  && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype
);

export const isJsonText = (value: JsonValue | undefined): value is string => String(value) === value;

export const isJsonNumber = (value: JsonValue | undefined): value is number => (
  Number(value) === value && Number.isFinite(Number(value))
);

export const isJsonBool = (value: JsonValue | undefined): value is boolean => value === true || value === false;

export const asJsonRow = (value: JsonValue | undefined): JsonRow => (isJsonRow(value) ? value : {});

export const asJsonArray = (value: JsonValue | undefined): JsonValue[] => (Array.isArray(value) ? value : []);

export const asJsonString = (value: JsonValue | undefined): string => (isJsonText(value) ? value : '');

export const asJsonNullableString = (value: JsonValue | undefined): string | null => (
  isJsonText(value) && value.length > 0 ? value : null
);

export const asJsonNumber = (value: JsonValue | undefined): number | null => (isJsonNumber(value) ? value : null);

export const parseJsonValue = (text: string | null | undefined): JsonValue | null => {
  if (!text) return null;
  try {
    // SAFETY: JSON.parse returns values within the JSON data model represented by JsonValue.
    return JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
};

export const errorMessage = (error: Error | string | JsonValue | undefined): string => {
  if (error instanceof Error) return error.message;
  return String(error ?? 'Unknown error');
};

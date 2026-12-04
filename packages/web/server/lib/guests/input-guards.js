export const hasErrorCode = (value) => value !== null && (typeof value === "object" || typeof value === "function") && ("code" in value);
export const isString = (value) => typeof value === "string";
export const hasErrorMessage = (value) => value !== null && (typeof value === "object" || typeof value === "function") && ("message" in value);
export const hasErrorName = (value) => value !== null && (typeof value === "object" || typeof value === "function") && ("name" in value);
export const hasStatusCode = (value) => value !== null && (typeof value === "object" || typeof value === "function") && ("statusCode" in value);
export const isJsonObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
export const isJsonContainer = (value) => !!value && typeof value === "object";

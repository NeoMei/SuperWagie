import { z } from "zod";

const plainObjectSchema = z.record(z.string(), z.unknown()).refine((value) => Object.getPrototypeOf(value) === Object.prototype);
const stringSchema = z.string();
const numberSchema = z.number();
const recordSchema = z.record(z.string(), z.unknown());

function isPlainObject(value) {
  return plainObjectSchema.safeParse(value).success;
}
export const isString = (value) => stringSchema.safeParse(value).success;
const asNonEmptyString = (value) => {
  const parsed = stringSchema.safeParse(value);
  if (!parsed.success) return null;
  const trimmed = parsed.data.trim();
  return trimmed ? trimmed : null;
};
const isBoolean = (value) => value === true || value === false;
const isNumber = (value) => numberSchema.safeParse(value).success;
const isInteger = (value) => Number.isInteger(value);
const isSafeInteger = (value) => Number.isSafeInteger(value);
export function isRecord(value) {
  return recordSchema.safeParse(value).success;
}
const isPresent = (value) => Boolean(value);
const hasProperties = (value) => value != null;

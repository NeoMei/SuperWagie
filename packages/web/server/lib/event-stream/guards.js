import { z } from "zod";

const jsonObjectSchema = z.record(z.string(), z.unknown());
const stringSchema = z.string();
const numberSchema = z.number();

export const isJsonObject = (value) => jsonObjectSchema.safeParse(value).success;
export const isString = (value) => stringSchema.safeParse(value).success;
const isJsonContainer = (value) => jsonObjectSchema.safeParse(value).success || Array.isArray(value);
const isNumber = (value) => numberSchema.safeParse(value).success;

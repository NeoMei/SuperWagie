import { isPlainObject, isString } from "../shared/guards.js";
const isAgentOptions = (value) => isPlainObject(value);
export const isWorkflowSchema = (value) => isPlainObject(value);
const isAnswerWrapper = (value) => isPlainObject(value);
const isWorkflowText = (value) => isString(value);
const hasErrorCode = (value) => value !== null && value !== undefined && ("code" in Object(value));
const hasErrorStatus = (value) => value !== null && value !== undefined && ("status" in Object(value));
const hasErrorMessage = (value) => value !== null && value !== undefined && ("message" in Object(value));

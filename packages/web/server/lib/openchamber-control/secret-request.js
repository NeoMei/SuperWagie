import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isString } from "../shared/guards.js";
import { OpenChamberControlError, controlErrorFields } from "./error.js";
import { createPageAnswers } from "./render-page.js";
import { createSecretRuns } from "./secret-run.js";
export const SECRET_REQUEST_MAX_LABEL_LENGTH = 120;
export const SECRET_REQUEST_MAX_REASON_LENGTH = 1000;
export const SECRET_REQUEST_MAX_PLACEHOLDER_LENGTH = 80;
const SECRET_MAX_VALUE_LENGTH = 16000;
export const SECRET_FILE_LIFETIME_MS = 24 * 60 * 60 * 1000;
const SAVED_NOTE = 'The user saved the secret to file, which only this user can read. Read it inside the command that needs it, such as TOKEN="$(cat <file>)" some-cli ...; never print, echo or log it, and never copy it into the project. The file is deleted 24 hours after it was saved.';
const DECLINED_NOTE = "The user declined to give this secret. Continue without it or say what it blocks; ask again only if they want to.";
const CHAT_SENT_EARLIER_NOTE = "The card did not wait: the user had already written in the chat before it appeared, and that message follows this result. Continue from that message; ask for the secret again only if it still fits.";
export const SECRET_REQUEST_CLOSED_IN_CHAT_NOTE = "The user wrote in the chat before the call finished; their message follows this result. If the card was still waiting, they gave no secret; if they pasted one in the chat, tell them to rotate it, since the chat keeps it. A command secret.run had started was stopped.";
export const SECRET_CONNECTION_LOST_NOTE = "The connection to SuperWagie was lost before this call finished, so its card is closed and no result came back. If secret.run had already started its command, that command may have finished or may still be running. Don't call this again on your own: say what is blocked and end your turn; the user can ask you to continue.";
const NOT_WAITING_MESSAGE = "This request is no longer waiting for a secret";
const isText = (value) => isString(value);
const readText = (value) => isText(value) ? value.trim() : "";
export const createSecretFiles = ({ directory, now = Date.now, fsPromises = fs }) => {
  const write = async (value) => {
    await fsPromises.mkdir(directory, { recursive: true, mode: 448 });
    await fsPromises.chmod(directory, 448);
    const file = path.join(directory, crypto.randomBytes(16).toString("hex"));
    try {
      await fsPromises.writeFile(file, value, { mode: 384, flag: "wx" });
    } catch (error) {
      await fsPromises.rm(file, { force: true }).catch(() => {});
      throw error;
    }
    return file;
  };
  const remove = (file) => fsPromises.rm(file, { force: true });
  const sweep = async () => {
    const names = await fsPromises.readdir(directory).catch(() => []);
    const cutoff = now() - SECRET_FILE_LIFETIME_MS;
    await Promise.all(names.map(async (name) => {
      const file = path.join(directory, name);
      const stat = await fsPromises.stat(file).catch(() => null);
      if (stat && stat.mtimeMs < cutoff)
        await remove(file).catch(() => {});
    }));
  };
  return { write, remove, sweep };
};
import { createSavedSecrets } from "./secret-store.js";
export { createSavedSecrets };
export const createSecretRequests = ({ isEnabled, files, onWaitChange, hasUnreadChat = async () => false, leases, saved, runCommand }) => {
  const waits = createPageAnswers({ onWaitChange });
  const runs = createSecretRuns({ waits, hasUnreadChat, leases, saved, run: runCommand });
  const assertEnabled = async () => {
    if (!await isEnabled()) {
      throw new OpenChamberControlError("The secret tool is turned off in SuperWagie settings", 403);
    }
  };
  const run = async (input, options = {}) => {
    await assertEnabled();
    return runs.execute(input, options);
  };
  const forget = async (input, call = {}) => {
    await assertEnabled();
    return runs.forget({ includeSaved: input.saved === true }, call);
  };
  const request = async (input, { sessionId, callId, directory, signal } = {}) => {
    await assertEnabled();
    if (!files) {
      throw new OpenChamberControlError("This server cannot store secrets", 503);
    }
    const label = readText(input.label);
    const reason = readText(input.reason);
    const placeholder = readText(input.placeholder);
    if (!label || !reason) {
      throw new OpenChamberControlError("label and reason are required: what the secret is, and what you will do with it", 400);
    }
    if (label.length > SECRET_REQUEST_MAX_LABEL_LENGTH) {
      throw new OpenChamberControlError(`label is ${label.length} characters; the limit is ${SECRET_REQUEST_MAX_LABEL_LENGTH}`, 400);
    }
    if (reason.length > SECRET_REQUEST_MAX_REASON_LENGTH) {
      throw new OpenChamberControlError(`reason is ${reason.length} characters; the limit is ${SECRET_REQUEST_MAX_REASON_LENGTH}`, 400);
    }
    if (placeholder.length > SECRET_REQUEST_MAX_PLACEHOLDER_LENGTH) {
      throw new OpenChamberControlError(`placeholder is ${placeholder.length} characters; the limit is ${SECRET_REQUEST_MAX_PLACEHOLDER_LENGTH}`, 400);
    }
    if (!sessionId || !callId) {
      throw new OpenChamberControlError("This connection cannot wait for a secret", 400);
    }
    if (await hasUnreadChat(sessionId)) {
      return { answer: { answered: false, reason: "chat-sent-earlier" }, note: CHAT_SENT_EARLIER_NOTE };
    }
    const answer = await waits.wait({ sessionId, callId, title: label, directory, signal });
    const data = answer.data == null ? undefined : Object(answer.data);
    const file = isText(data?.file) ? data.file : null;
    if (signal?.aborted) {
      if (file)
        await files.remove(file).catch(() => {});
      throw new OpenChamberControlError("The card stopped waiting before the user answered", 499);
    }
    if (answer.summary === "saved" && file) {
      return { answer: { status: "saved", file }, note: SAVED_NOTE };
    }
    return { answer: { status: "declined" }, note: DECLINED_NOTE };
  };
  const settle = (sessionId, callId, summary, data) => {
    try {
      waits.answer({ sessionId, callId, summary, data });
    } catch (error) {
      if (controlErrorFields(error)?.statusCode === 404)
        throw new OpenChamberControlError(NOT_WAITING_MESSAGE, 404);
      throw error;
    }
  };
  const answer = async (input = {}) => {
    const sessionId = readText(input.sessionId);
    const callId = readText(input.callId);
    if (!sessionId || !callId) {
      throw new OpenChamberControlError("sessionId and callId are required", 400);
    }
    if (input.declined === true) {
      settle(sessionId, callId, "declined", null);
      return { status: "declined" };
    }
    if (runs.fieldsFor(sessionId, callId))
      return runs.submit(sessionId, callId, input, settle);
    const value = isText(input.value) ? input.value : "";
    if (!value.trim()) {
      throw new OpenChamberControlError("value is required", 400);
    }
    if (value.length > SECRET_MAX_VALUE_LENGTH) {
      throw new OpenChamberControlError(`The secret is ${value.length} characters; the limit is ${SECRET_MAX_VALUE_LENGTH}`, 413);
    }
    if (!files) {
      throw new OpenChamberControlError("This server cannot store secrets", 503);
    }
    const file = await files.write(value);
    try {
      settle(sessionId, callId, "saved", { file });
    } catch (error) {
      await files.remove(file).catch(() => {});
      throw error;
    }
    return { status: "saved" };
  };
  const fields = (input = {}) => {
    const asked = runs.fieldsFor(readText(input.sessionId), readText(input.callId));
    if (!asked)
      throw new OpenChamberControlError(NOT_WAITING_MESSAGE, 404);
    return asked;
  };
  const forgetSaved = async (input = {}) => {
    const card = await runs.forgetSaved(readText(input.sessionId), readText(input.callId), readText(input.env));
    if (!card)
      throw new OpenChamberControlError(NOT_WAITING_MESSAGE, 404);
    return card;
  };
  const execute = (action, input, call) => {
    if (action === "secret.run")
      return run(input, call);
    if (action === "secret.forget")
      return forget(input, call);
    if (action === "secret.request")
      return request(input, call);
    throw new OpenChamberControlError(`Unsupported SuperWagie action: ${action}`, 400);
  };
  return { execute, request, run, forget, answer, fields, forgetSaved, release: waits.release };
};

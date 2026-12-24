import { areRemoteMachineFilesBlocked, REMOTE_MACHINE_FILES_BLOCKED_ERROR } from "../enterprise-mode.js";
import { createMachineFileSeal, MACHINE_FILE_KEY_ROUTE, verifyMachineFileKey } from "../node-self/file-seal.js";
import { failureCode, NodeError } from "./errors.js";
import { readAnswerText } from "./transport.js";

export class MachineFileSealError extends NodeError {
  status;
  constructor(code, message, status = 409) {
    super(code, message);
    this.status = status;
  }
}
export const machineKeyChanged = (machine) => new MachineFileSealError("machine_key_changed", `${machine} presents a different key than when it was added. Add it again if it was reinstalled.`);
export const machineFilesNeedUpdate = (machine) => new MachineFileSealError("insecure_route", `Update OpenChamber on ${machine} to send files to it over this connection`);
export const verifyFileKeyAnswer = async (text, node) => {
  const key = await verifyMachineFileKey(text, node.serverId);
  if (!key)
    throw machineKeyChanged(node.name);
  return key;
};
export const sameMachineFileKey = (a, b) => a.x === b.x && a.y === b.y;
const requireFilesAllowed = () => {
  if (areRemoteMachineFilesBlocked())
    throw new MachineFileSealError("enterprise_mode", REMOTE_MACHINE_FILES_BLOCKED_ERROR, 403);
};
export const createMachineFileSealing = ({ registry, request }) => async (nodeId, kind = "project-files") => {
  if (kind === "project-files")
    requireFilesAllowed();
  const node = (await registry.list()).find((entry) => entry.id === nodeId);
  if (!node)
    throw new MachineFileSealError("node_not_found", "There is no such machine", 404);
  const answer = await request(nodeId, { method: "GET", path: MACHINE_FILE_KEY_ROUTE, headers: { accept: "application/json" }, timeoutMs: 15000 }).catch((error) => {
    if (failureCode(error) === "server_mismatch")
      throw machineKeyChanged(node.name);
    throw error;
  });
  if (answer.status !== 200) {
    answer.body.destroy();
    if (answer.status === 404 || answer.status === 405)
      throw machineFilesNeedUpdate(node.name);
    throw new MachineFileSealError("file_key_unavailable", `Could not verify the file encryption key on ${node.name}`, answer.status >= 500 ? 503 : 409);
  }
  const fileKey = await verifyFileKeyAnswer(await readAnswerText(answer.body, 4096), node);
  const updated = await registry.update(nodeId, (latest) => {
    if (node.serverId !== latest.serverId || latest.fileKey && !sameMachineFileKey(latest.fileKey, fileKey)) {
      throw machineKeyChanged(latest.name);
    }
    if (latest.removal === "pending" || node.clientId !== latest.clientId) {
      throw new MachineFileSealError("node_refused", `The connection to ${latest.name} changed. Try sending the files again.`);
    }
    return latest.fileKey ? latest : { ...latest, fileKey };
  });
  if (!updated)
    throw new MachineFileSealError("node_not_found", "There is no such machine", 404);
  const seal = await createMachineFileSeal(updated.serverId, fileKey);
  const sealForMachine = (payload, purpose) => {
    if (kind === "project-files")
      requireFilesAllowed();
    return seal(payload, purpose);
  };
  return sealForMachine;
};

import { areDevicesBlocked, areRemoteMachinesBlocked } from "../enterprise-mode.js";
const isMachineClientKind = (kind) => kind === "hub" || kind === "desktop";
const isDeviceClientKind = (kind) => kind === "mobile" || kind === "browser" || kind === "desktop";
export const refusesClientKindByPolicy = (kind) => isMachineClientKind(kind) && areRemoteMachinesBlocked() || isDeviceClientKind(kind) && areDevicesBlocked();
export const CLIENT_POLICY_REFUSAL = {
  error: "Your organization's policy doesn't let this device or computer connect to this one.",
  code: "enterprise_mode"
};

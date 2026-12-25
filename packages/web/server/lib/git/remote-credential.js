import { randomUUID } from "node:crypto";
import { createGitCredentialBroker } from "./credential-broker.js";
import { createHttpsCredentialReference, createSshCredentialReference, normalizeGitRemoteEndpoint } from "./credential-resolver.js";
import { getProfiles, toPublicGitIdentityProfile } from "./identity-storage.js";
import { applyManagedSshKey, isUrlRewriteKey, isolateManagedHome, managedBaseConfigArgs, managedConfigKeysArgs, managedEnvironment, managedHttpsConfigEnv } from "./managed-transport.js";
import { runGitCommand } from "./service.js";
const leaseAccountHttpsCredential = async (remoteUrl, account, accounts, timeoutMs, configuredKeys = []) => {
  const stored = await accounts.readAccount(account);
  if (!stored || stored.credentialId !== account.accountId)
    return null;
  const operationId = randomUUID();
  const credential = await accounts.credentialResolver.resolve({
    mode: "managed",
    credentialId: createHttpsCredentialReference({
      provider: account.provider,
      instance: account.instance,
      credentialId: stored.credentialId,
      credentialRevision: stored.credentialRevision,
      providerUserId: stored.providerUserId
    }),
    endpoint: normalizeGitRemoteEndpoint(remoteUrl),
    operationId,
    deadline: Date.now() + timeoutMs
  });
  if (!("transport" in credential) || credential.transport !== "https")
    return null;
  const broker = createGitCredentialBroker({ capacity: 1, ttlMs: timeoutMs });
  await broker.start();
  let lease;
  try {
    lease = broker.issue({ operationId, credential });
  } catch (error) {
    await broker.close();
    throw error;
  }
  return {
    args: [...lease.gitConfigArgs],
    env: { ...lease.env, ...managedHttpsConfigEnv(remoteUrl, configuredKeys), GIT_ALLOW_PROTOCOL: "https" },
    secrets: [credential.password, ...lease.redactionSecrets ?? []],
    release: async () => {
      lease.revoke();
      await broker.close().catch(() => {});
    }
  };
};
const hostOf = (url) => {
  const scp = /^(?:[^/@]+@)?([^/:]+):(?!\/\/)/.exec(url);
  if (scp?.[1])
    return scp[1].toLowerCase();
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};
const proposeRemoteIdentity = (profiles, remoteUrl, defaultIdentityId) => {
  const host = hostOf(remoteUrl);
  const https = /^https:\/\//i.test(remoteUrl);
  const ssh = !/^https?:\/\//i.test(remoteUrl);
  const applicable = profiles.filter((profile) => (!profile.account || hostOf(profile.account.instance.includes("://") ? profile.account.instance : `https://${profile.account.instance}`) === host) && (profile.transport === "ssh" ? ssh : profile.transport === "system" || https));
  return applicable.find((profile) => profile.account) ?? applicable.find((profile) => profile.id === defaultIdentityId) ?? null;
};
const configuredTransportKeys = async (cwd, env) => {
  const result = await runGitCommand(cwd, managedConfigKeysArgs(), { env, timeoutMs: 5000 });
  if (!result.success && result.exitCode !== 1)
    throw new Error("Git transport configuration is unavailable");
  return result.stdout.split(/\r?\n/).filter(Boolean);
};
export const createRemoteCredentials = ({ accounts, readDefaultIdentityId, platform = process.platform }) => async (remoteUrl, cwd, base, timeoutMs) => {
  const identity = proposeRemoteIdentity(getProfiles().map(toPublicGitIdentityProfile), remoteUrl, await readDefaultIdentityId());
  const keyId = identity?.transport === "ssh" ? identity.sshCredentialId : undefined;
  const account = identity?.transport === "account" ? identity.account : null;
  if (!keyId && !account)
    return null;
  const env = managedEnvironment(base, platform);
  env.GIT_ALLOW_PROTOCOL = keyId ? "ssh" : "https";
  if (!keyId)
    isolateManagedHome(env, platform);
  const configuredKeys = await configuredTransportKeys(cwd, env);
  if (configuredKeys.some(isUrlRewriteKey))
    return null;
  if (keyId) {
    const credential = await accounts.credentialResolver.resolve({
      mode: "managed",
      credentialId: createSshCredentialReference(keyId),
      endpoint: normalizeGitRemoteEndpoint(remoteUrl),
      operationId: randomUUID(),
      deadline: Date.now() + timeoutMs
    });
    if (!("transport" in credential) || credential.transport !== "ssh")
      return null;
    const { key } = credential;
    const secrets = applyManagedSshKey(env, key).filter((secret) => Boolean(secret));
    return {
      args: [...managedBaseConfigArgs(platform), "-c", "submodule.recurse=false", "-c", "fetch.recurseSubmodules=false"],
      env,
      secrets,
      release: async () => {
        await key.cleanup?.();
      }
    };
  }
  if (!account)
    return null;
  const lease = await leaseAccountHttpsCredential(remoteUrl, account, accounts, timeoutMs, configuredKeys);
  if (!lease)
    return null;
  return { args: [...managedBaseConfigArgs(platform), ...lease.args], env: Object.assign(env, lease.env), secrets: lease.secrets, release: lease.release };
};

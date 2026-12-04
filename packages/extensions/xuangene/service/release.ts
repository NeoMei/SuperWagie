// Release metadata. Installed CLIs answer through `update --manifest`; a machine
// with no CLI reads the static `manifest.json` the release pipeline publishes.
import { jsonArray, jsonRow, jsonText, type JsonValue } from '../shared/json.ts';
import type { Arch, HostOS } from './cli.ts';

// Compiled into the signed build: changing it means shipping a new release.
// The tag in `{base}/{tag}/{file}` keeps its leading `v`; only version compares strip it.
//
// This constant is only for the first install on a machine with no CLI: the
// static release manifest path. An installed CLI asks its own baked channel,
// which no environment variable here can override.
//
// Accepted on 2026-12-04: with the XUANGENE_KF_RELEASE_API_BASE injection gone,
// the baked base is the only entry. A binary baked with a wrong or retired base
// can no longer be fixed from the panel, only by reinstalling the CLI by hand.
// That is the price of dropping the only remote correction path (the alternative
// was opening a hole in the trust root at runtime). Do not add the injection back.
export const RELEASE_BASE = 'https://xuangene.quukk.com/api/kf/cli/releases';

export type Artifact = { os: HostOS; arch: Arch; format: string; url: string; sha256: string };

export type ArtifactResult =
  | { ok: true; version: string | null; artifact: Artifact }
  | { ok: false; code: string; message: string };

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_FILE = /^[^/\\]+$/;
const SAFE_TAG = /^[A-Za-z0-9._-]+$/;

const versionOf = (value: string): string => value.trim().replace(/^v/i, '').toLowerCase();

export const selectArtifact = (manifest: JsonValue | undefined, os: HostOS, arch: Arch): ArtifactResult => {
  const value = jsonRow(manifest);
  if (!value) return { ok: false, code: 'release-check-failed', message: 'update --manifest returned no JSON' };
  if (value.ok === false) {
    return {
      ok: false,
      code: jsonText(value.code) ?? 'release-check-failed',
      message: jsonText(value.message) ?? 'update --manifest failed',
    };
  }
  const version = jsonText(value.version);
  // Without it the post-install comparison silently disappears (expectVersion
  // would be undefined), so a version-less manifest is refused here too.
  if (!version) return { ok: false, code: 'release-inconsistent', message: 'update --manifest has no version' };
  const artifacts = jsonArray(value.artifacts) ?? [];
  const match = artifacts.map(jsonRow).find((item) => item?.os === os && item.arch === arch);
  if (!match) return { ok: false, code: 'unsupported-platform', message: `no ${os}/${arch} artifact in this release` };
  const url = jsonText(match.url) ?? '';
  const format = jsonText(match.format) ?? '';
  const sha256 = jsonText(match.sha256) ?? '';
  if (!url || !format) return { ok: false, code: 'checksums-incomplete', message: 'artifact lacks url or format' };
  if (!/^[a-f0-9]{64}$/i.test(sha256)) {
    return { ok: false, code: 'checksums-incomplete', message: 'artifact has no sha256; refusing to install' };
  }
  return { ok: true, version, artifact: { os, arch, format, url, sha256: sha256.toLowerCase() } };
};

/**
 * Same shape as `update --manifest`, except the pipeline publishes a bare file
 * name and the URL is composed here. Every piece that joins that URL is checked
 * before it is used: a bad `file` or `sha256` is a hard refusal, not a retry.
 */
export const selectStaticArtifact = (
  manifest: JsonValue | undefined, base: string, tag: string, os: HostOS, arch: Arch,
): ArtifactResult => {
  if (!SAFE_TAG.test(tag) || tag.includes('..')) {
    return { ok: false, code: 'release-check-failed', message: 'latest tag is not a safe path segment' };
  }
  const value = jsonRow(manifest);
  if (!value) return { ok: false, code: 'release-check-failed', message: 'manifest.json returned no JSON' };
  const version = jsonText(value.version);
  // A missing or mismatched version disables the post-install comparison, so the
  // check has to happen here, before anything is downloaded.
  if (!version) return { ok: false, code: 'release-inconsistent', message: 'manifest.json has no version' };
  if (versionOf(version) !== versionOf(tag)) {
    return { ok: false, code: 'release-inconsistent', message: `manifest version ${version} does not match release tag ${tag}` };
  }
  const artifacts = jsonArray(value.artifacts) ?? [];
  const match = artifacts.map(jsonRow).find((item) => item?.os === os && item.arch === arch);
  if (!match) return { ok: false, code: 'unsupported-platform', message: `no ${os}/${arch} artifact in this release` };
  const file = jsonText(match.file) ?? '';
  const format = jsonText(match.format) ?? '';
  const sha256 = jsonText(match.sha256) ?? '';
  if (!file || !SAFE_FILE.test(file) || file.includes('..')) {
    return { ok: false, code: 'checksums-incomplete', message: 'artifact file name escapes the release directory' };
  }
  if (!format) return { ok: false, code: 'checksums-incomplete', message: 'artifact lacks format' };
  if (!SHA256.test(sha256)) {
    return { ok: false, code: 'checksums-incomplete', message: 'artifact has no lowercase sha256; refusing to install' };
  }
  return {
    ok: true,
    version,
    artifact: { os, arch, format, url: `${base}/${tag}/${file}`, sha256 },
  };
};

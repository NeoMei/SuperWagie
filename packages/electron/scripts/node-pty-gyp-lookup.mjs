import fs from 'node:fs/promises';

// node-pty enables Spectre mitigations in binding.gyp, which requires the
// optional Spectre mitigation libraries from the Visual Studio installer.
// Build machines without that component fail node-gyp with MSB8040. Drop the
// flag for the local rebuild: the packaged desktop app runs on the user's
// machine, not a public service boundary, and the flag only exists in the
// upstream default config.
export async function dropNodePtySpectreMitigation(bindingPath, writeFile = fs.writeFile) {
  const original = await fs.readFile(bindingPath);
  const source = original.toString('utf8');
  const flag = "'SpectreMitigation': 'Spectre'";
  if (!source.includes(flag)) return async () => {};
  try {
    await writeFile(bindingPath, source.replace(flag, "'SpectreMitigation': 'false'"));
  } catch (error) {
    await fs.writeFile(bindingPath, original);
    throw error;
  }
  return () => fs.writeFile(bindingPath, original);
}

// GYP's argv form bypasses CMD AutoRun output when resolving this dependency.
export async function useDirectNodePtyTargetLookup(bindingPath, writeFile = fs.writeFile) {
  const original = await fs.readFile(bindingPath);
  const source = original.toString('utf8');
  const shellLookup = String.raw`<!(node -p \"require('node-addon-api').targets\")`;
  const argvLookup = String.raw`<!([\"node\", \"-p\", \"require('node-addon-api').targets\"])`;
  if (source.split(shellLookup).length !== 2) {
    throw new Error('Expected exactly one node-addon-api lookup in node-pty binding.gyp; review the dependency before rebuilding');
  }
  try {
    await writeFile(bindingPath, source.replace(shellLookup, argvLookup));
  } catch (error) {
    await fs.writeFile(bindingPath, original);
    throw error;
  }
  return () => fs.writeFile(bindingPath, original);
}

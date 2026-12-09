import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const electronRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJsonPath = path.join(electronRoot, 'package.json');
const installerNshPath = path.join(electronRoot, 'resources', 'installer.nsh');

const readInstallerScript = () => fs.readFileSync(installerNshPath, 'utf8');

test('Windows NSIS packaging includes resources/installer.nsh and preserves app identity', () => {
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  assert.equal(pkg.build.appId, 'com.quukk.superwagie');
  assert.equal(pkg.build.nsis.include, 'resources/installer.nsh');
  assert.equal(pkg.build.nsis.oneClick, false);
  assert.equal(pkg.build.nsis.allowToChangeInstallationDirectory, true);
});

test('installer.nsh overrides APP_FILENAME to SuperWagie cleanly for -WX builds', () => {
  const script = readInstallerScript();
  assert.match(
    script,
    /!ifdef APP_FILENAME\s+!undef APP_FILENAME\s+!endif\s+!define APP_FILENAME "SuperWagie"/,
  );
  assert.match(script, /ManifestDPIAware true/);
});

test('installer.nsh migrates legacy @openchamberelectron paths without overriding /D=', () => {
  const script = readInstallerScript();
  const legacySegment = '\\@openchamberelectron';
  assert.equal(legacySegment.length, 21);
  assert.equal(`${legacySegment}\\`.length, 22);

  assert.match(script, /!macro normalizeLegacyInstallDir/);
  assert.match(script, /!insertmacro GetDParameter \$R0/);
  assert.match(script, /StrCpy \$R1 \$INSTDIR "" -22/);
  assert.match(script, /StrCpy \$INSTDIR \$INSTDIR -22/);
  assert.match(script, /StrCpy \$R1 \$INSTDIR "" -21/);
  assert.match(script, /StrCpy \$INSTDIR \$INSTDIR -21/);
  assert.match(script, /StrCpy \$INSTDIR "\$INSTDIR\\\$\{APP_FILENAME\}"/);

  // Invoked for silent updates, interactive directory picking, and elevated inner instances.
  assert.match(script, /!macro customInit[\s\S]*?!insertmacro normalizeLegacyInstallDir[\s\S]*?SetSilent silent/);
  assert.match(script, /!macro customInstallMode[\s\S]*?!insertmacro setInstallModePerUser[\s\S]*?!insertmacro normalizeLegacyInstallDir/);
  assert.match(script, /!macro customInstallMode[\s\S]*?!insertmacro setInstallModePerAllUsers[\s\S]*?!insertmacro normalizeLegacyInstallDir/);
  assert.match(script, /!macro customPageAfterChangeDir[\s\S]*?!insertmacro normalizeLegacyInstallDir/);
});

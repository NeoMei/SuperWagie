# electron-builder inserts this file at the top of the NSIS installer and
# uninstaller scripts. The build.nsis.include option in package.json points
# here.
#
# electron-builder falls back to package.json's sanitizedName
# (@openchamberelectron) when productName contains non-ASCII characters.
# Override APP_FILENAME so Windows installs into ...\SuperWagie while keeping
# APP_GUID (derived from appId) and PRODUCT_FILENAME unchanged.
!ifdef APP_FILENAME
  !undef APP_FILENAME
!endif
!define APP_FILENAME "SuperWagie"

# An executable that declares no DPI awareness is scaled by Windows as a
# bitmap, so the installer and the uninstaller look blurred at a display scale
# factor above 100 percent. NSIS scales its own dialogs when the manifest
# declares DPI awareness.
!macro customHeader
  ManifestDPIAware true
!macroend

# Migrate a legacy ...\@openchamberelectron installation directory to
# ...\SuperWagie on upgrade while preserving custom parent directories and
# respecting explicit /D= command-line overrides.
!macro normalizeLegacyInstallDir
  !ifndef BUILD_UNINSTALLER
    Push $R0
    Push $R1
    !insertmacro GetDParameter $R0
    ${if} $R0 == ""
      StrCpy $R1 $INSTDIR "" -22
      ${if} $R1 == "\@openchamberelectron\"
        StrCpy $INSTDIR $INSTDIR -22
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${else}
        StrCpy $R1 $INSTDIR "" -21
        ${if} $R1 == "\@openchamberelectron"
          StrCpy $INSTDIR $INSTDIR -21
          StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
        ${endif}
      ${endif}
    ${endif}
    Pop $R1
    Pop $R0
  !endif
!macroend

# Keep the scope selected from the existing installation or per-user default,
# and normalize the legacy directory before the directory picker renders.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} $installMode == "all"
      StrCpy $hasPerMachineInstallation "1"
      StrCpy $hasPerUserInstallation "0"
      ${ifNot} ${UAC_IsAdmin}
        ShowWindow $HWNDPARENT ${SW_HIDE}
        !insertmacro UAC_RunElevated
        Quit
      ${endIf}
      !insertmacro setInstallModePerAllUsers
      !insertmacro normalizeLegacyInstallDir
      Abort
    ${else}
      StrCpy $hasPerMachineInstallation "0"
      StrCpy $hasPerUserInstallation "1"
      !insertmacro setInstallModePerUser
      !insertmacro normalizeLegacyInstallDir
      Abort
    ${endif}
  !endif
!macroend

# Safety net for elevated per-machine UAC inner instances, where multiUserUi.nsh
# skips customInstallMode before showing the directory page. Runs before
# assistedInstaller.nsh's instFilesPre so a legacy path never becomes
# ...\@openchamberelectron\SuperWagie.
!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Function normalizeLegacyInstallDirBeforeInstFiles
      !insertmacro normalizeLegacyInstallDir
      Abort
    FunctionEnd

    Page custom normalizeLegacyInstallDirBeforeInstFiles
  !endif
!macroend

# Existing clients pass --updated --force-run. Normalize legacy install paths
# and skip every wizard page during updates so the new app starts afterwards.
!macro customInit
  !insertmacro normalizeLegacyInstallDir
  ${if} ${isUpdated}
    SetSilent silent
  ${endif}
!macroend

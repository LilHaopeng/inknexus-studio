Unicode True
SilentInstall silent
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "墨枢 InkNexus Studio 2.1.10"
Caption "墨枢 InkNexus Studio 2.1.10 安装程序"
Icon "icon.ico"
OutFile "..\dist\墨枢 InkNexus Studio Setup 2.1.10.exe"

VIProductVersion "2.1.10.0"
VIAddVersionKey "ProductName" "墨枢 InkNexus Studio"
VIAddVersionKey "CompanyName" "LilHaopeng"
VIAddVersionKey "FileDescription" "墨枢 InkNexus Studio 安装程序"
VIAddVersionKey "FileVersion" "2.1.10.0"
VIAddVersionKey "ProductVersion" "2.1.10"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 LilHaopeng (MIT License)"

!include "FileFunc.nsh"

Section "Install"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\payload"
  File /r "..\dist\win-unpacked\*.*"

  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/INSTALLDIR=" $R2
  IfErrors 0 +2
    StrCpy $R2 ""
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  IfErrors run_gui run_silent

run_silent:
  StrCmp $R2 "" 0 run_silent_dir
  ExecWait '"$PLUGINSDIR\payload\墨枢 InkNexus Studio.exe" --installer-mode --silent --payload-dir="$PLUGINSDIR\payload"' $0
  Goto done

run_silent_dir:
  ExecWait '"$PLUGINSDIR\payload\墨枢 InkNexus Studio.exe" --installer-mode --silent --payload-dir="$PLUGINSDIR\payload" --install-dir="$R2"' $0
  Goto done

run_gui:
  ExecWait '"$PLUGINSDIR\payload\墨枢 InkNexus Studio.exe" --installer-mode --payload-dir="$PLUGINSDIR\payload"' $0

done:
  SetErrorLevel $0
SectionEnd

Unicode True
SilentInstall silent
RequestExecutionLevel user
Name "卸载 墨枢 InkNexus Studio"
Caption "卸载 Ink Nexus"
Icon "icon.ico"
OutFile "..\dist\win-unpacked\uninstall.exe"

VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "Ink Nexus"
VIAddVersionKey "CompanyName" "LilHaopeng"
VIAddVersionKey "FileDescription" "Ink Nexus 卸载程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}.0"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 LilHaopeng (MIT License)"

Section "DoUninstall"
  IfSilent skip_confirm
  MessageBox MB_YESNO|MB_ICONQUESTION "确定要卸载 Ink Nexus（墨枢 InkNexus Studio）吗？$\r$\n$\r$\n注：您的作品目录 Contents（所有小说/大纲/设定文档）与独立 skills 规范库将会被安全保留。" IDYES skip_confirm
  Abort

skip_confirm:
  nsExec::Exec 'taskkill /IM "墨枢 InkNexus Studio.exe" /F'

  ; 删除桌面与开始菜单快捷方式（含旧版快捷方式名称）
  Delete "$DESKTOP\Ink Nexus.lnk"
  Delete "$DESKTOP\墨枢 InkNexus Studio.lnk"
  RMDir /r "$SMPROGRAMS\Ink Nexus"
  RMDir /r "$SMPROGRAMS\墨枢 InkNexus Studio"

  ; 清理开机自启与卸载注册表项、安装元信息
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "InkNexusStudio"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\InkNexusStudio"
  Delete "$APPDATA\InkNexusStudio\install-meta.json"

  ; 仅删除应用程序目录与二进制，严禁删除 Contents 用户作品目录
  RMDir /r "$EXEDIR\resources"
  RMDir /r "$EXEDIR\locales"
  RMDir /r "$EXEDIR\swiftshader"
  Delete "$EXEDIR\墨枢 InkNexus Studio.exe"
  Delete "$EXEDIR\*.dll"
  Delete "$EXEDIR\*.pak"
  Delete "$EXEDIR\*.dat"
  Delete "$EXEDIR\*.bin"
  Delete "$EXEDIR\*.json"
  Delete "$EXEDIR\*.html"
  Delete "$EXEDIR\*.txt"
  Delete "$EXEDIR\AGENT_BRIDGE_README.md"
  Delete "$EXEDIR\uninstall.cmd"

  ; 延迟自删除 uninstall.exe；仅在目录完全为空时尝试移除安装目录（含 Contents 时保留目录）
  nsExec::Exec 'cmd.exe /c start "" /b cmd.exe /c "timeout /t 2 /nobreak >nul & del /f /q ""$EXEDIR\uninstall.exe"" >nul 2>nul & rmdir ""$EXEDIR"" >nul 2>nul"'

  IfSilent +2
  MessageBox MB_OK|MB_ICONINFORMATION "Ink Nexus 已卸载完成。$\r$\n您的数据、Contents 作品文件夹与 skills 规范库均已安全保留。"
SectionEnd

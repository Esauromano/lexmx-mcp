; =============================================================================
; LexMX MCP — Asistente de instalación oficial para Windows (Inno Setup 6)
; =============================================================================
; Compila con: iscc distribution\windows\LexMX-MCP.iss
; Prerrequisito: dist\lexmx-mcp-win-x64.exe (generado con Bun --compile)

#define MyAppName "LexMX MCP"
#define MyAppVersion "1.1.0"
#define MyAppPublisher "LexMX / Esauromano"
#define MyAppURL "https://github.com/Esauromano/lexmx-mcp"
#define MyAppExeName "lexmx-mcp.exe"

[Setup]
AppId={{8D6B9E3A-4C72-4F5A-9B31-5E2D74B2F901}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
AppUpdatesURL={#MyAppURL}/releases
DefaultDirName={autopf}\{#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..\..\dist
OutputBaseFilename=LexMX-MCP-Setup
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[CustomMessages]
spanish.ConfigureClaudeTask=Configurar Claude Desktop automáticamente (%APPDATA%\Claude\claude_desktop_config.json)
spanish.ConfigureClaudeGroup=Integración con Claude Desktop:
spanish.ConfigureClaudeStatus=Registrando LexMX MCP en Claude Desktop (UTF-8 sin BOM)...

[Tasks]
Name: "configureclaude"; Description: "{cm:ConfigureClaudeTask}"; GroupDescription: "{cm:ConfigureClaudeGroup}"; Flags: checkedonce

[Files]
Source: "..\..\dist\lexmx-mcp-win-x64.exe"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
Source: "configure_claude_exe.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\configure_claude_exe.ps1"" -ExePath ""{app}\{#MyAppExeName}"""; StatusMsg: "{cm:ConfigureClaudeStatus}"; Flags: runhidden waituntilterminated; Tasks: configureclaude

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\configure_claude_exe.ps1"" -Uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveLexMxClaudeConfig"

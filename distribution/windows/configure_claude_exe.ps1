<#
.SYNOPSIS
    Registra o elimina el binario lexmx-mcp.exe en Claude Desktop (usado por Inno Setup).

.DESCRIPTION
    Mantiene intactos todos los demás servidores en %APPDATA%\Claude\claude_desktop_config.json,
    genera respaldo .bak-lexmx y escribe siempre UTF-8 SIN BOM.
#>
[CmdletBinding()]
param(
    [string]$ExePath = "",
    [string]$DataDir = "",
    [string]$ConfigPath = "",
    [switch]$Uninstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $localApp = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME "AppData\Local" }
    $DataDir = Join-Path $localApp "LexMX-MCP\data"
}

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
    $roamingApp = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $HOME "AppData\Roaming" }
    $ConfigPath = Join-Path $roamingApp "Claude\claude_desktop_config.json"
}

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Content
    )
    $parent = Split-Path -Path $Path -Parent
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

if ($Uninstall) {
    if (-not (Test-Path -LiteralPath $ConfigPath)) {
        exit 0
    }
    $backupPath = "$ConfigPath.bak-lexmx"
    Copy-Item -LiteralPath $ConfigPath -Destination $backupPath -Force

    $rawJson = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($rawJson)) {
        exit 0
    }
    try {
        $configObj = $rawJson | ConvertFrom-Json
    } catch {
        exit 0
    }

    if (($configObj.PSObject.Properties.Name -contains "mcpServers") -and $null -ne $configObj.mcpServers) {
        if ($configObj.mcpServers.PSObject.Properties.Name -contains "lexmx") {
            $configObj.mcpServers.PSObject.Properties.Remove("lexmx")
            $jsonOut = ($configObj | ConvertTo-Json -Depth 12) + "`n"
            Write-Utf8NoBom -Path $ConfigPath -Content $jsonOut
        }
    }
    exit 0
}

if ([string]::IsNullOrWhiteSpace($ExePath)) {
    throw "Debes especificar -ExePath apuntando a lexmx-mcp.exe."
}

if (-not (Test-Path -LiteralPath $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}

$configObj = $null
if (Test-Path -LiteralPath $ConfigPath) {
    $backupPath = "$ConfigPath.bak-lexmx"
    Copy-Item -LiteralPath $ConfigPath -Destination $backupPath -Force
    $rawJson = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    if (-not [string]::IsNullOrWhiteSpace($rawJson)) {
        $configObj = $rawJson | ConvertFrom-Json
    }
}

if ($null -eq $configObj) {
    $configObj = New-Object PSObject
}

if (-not ($configObj.PSObject.Properties.Name -contains "mcpServers") -or $null -eq $configObj.mcpServers) {
    $configObj | Add-Member -MemberType NoteProperty -Name "mcpServers" -Value (New-Object PSObject) -Force
}

$resolvedExe = [System.IO.Path]::GetFullPath($ExePath)
$lexmxEntry = [ordered]@{
    command = $resolvedExe
    args    = [string[]]@()
    env     = [ordered]@{
        LEXGRO_DATA_DIR = $DataDir
    }
}

$configObj.mcpServers | Add-Member -MemberType NoteProperty -Name "lexmx" -Value $lexmxEntry -Force

$jsonOut = ($configObj | ConvertTo-Json -Depth 12) + "`n"
Write-Utf8NoBom -Path $ConfigPath -Content $jsonOut

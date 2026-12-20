<#
.SYNOPSIS
    Instalador oficial en 1 clic de LexMX MCP para Windows (Claude Desktop).

.DESCRIPTION
    1. Verifica que Node.js esté instalado (en modo npx/local con .mjs); si falta,
       lo instala automáticamente con winget (OpenJS.NodeJS.LTS) y refresca $env:Path.
    2. Configura %APPDATA%\Claude\claude_desktop_config.json soportando:
       - Modo npx (defecto): usa "cmd" "/c" "npx" "-y" "github:Esauromano/lexmx-mcp"
         para evitar errores ENOENT en Windows.
       - Modo local / -ExePath: configura directamente lexmx-mcp.exe o node + index.mjs.
    3. Crea respaldo .bak-lexmx, preserva TODOS los servidores mcpServers existentes
       y guarda el JSON en UTF-8 SIN BOM.

.EXAMPLE
    .\instalar_lexmx_mcp.ps1
.EXAMPLE
    .\instalar_lexmx_mcp.ps1 -Mode local -ScriptPath "C:\LexMX\dist\index.mjs"
.EXAMPLE
    .\instalar_lexmx_mcp.ps1 -Mode local -ExePath "C:\Program Files\LexMX MCP\lexmx-mcp.exe"
#>
[CmdletBinding()]
param(
    [ValidateSet("npx", "local")]
    [string]$Mode = "npx",

    [string]$ExePath = "",

    [string]$ScriptPath = "",

    [string]$DataDir = "",

    [string]$ConfigPath = "",

    [switch]$SkipNodeCheck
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

function Refresh-SessionPath {
    $machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if ($machinePath) { $parts += $machinePath }
    if ($userPath) { $parts += $userPath }
    if ($parts.Count -gt 0) {
        $env:Path = ($parts -join ";")
    }
}

function Ensure-NodeInstalled {
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if ($nodeCmd) {
        $ver = (& node --version 2>$null)
        Write-Host "[OK] Node.js detectado: $ver ($($nodeCmd.Source))" -ForegroundColor Green
        return $nodeCmd.Source
    }

    Write-Host "[INFO] Node.js no está instalado. Intentando instalar OpenJS.NodeJS.LTS con winget..." -ForegroundColor Yellow
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw "No se encontró 'winget' en este equipo. Instala Node.js LTS manualmente desde https://nodejs.org/es y vuelve a ejecutar este instalador."
    }

    & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements --silent
    if ($LASTEXITCODE -ne 0) {
        throw "La instalación de OpenJS.NodeJS.LTS vía winget falló (código $LASTEXITCODE). Instala Node.js LTS desde https://nodejs.org/es."
    }

    Refresh-SessionPath
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        $fallbackNode = Join-Path $env:ProgramFiles "nodejs\node.exe"
        if (Test-Path -LiteralPath $fallbackNode) {
            $env:Path = "$(Split-Path $fallbackNode -Parent);$env:Path"
            $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
        }
    }

    if (-not $nodeCmd) {
        throw "Node.js fue instalado pero aún no aparece en PATH. Cierra esta ventana, ábrela nuevamente y ejecuta el instalador otra vez."
    }

    $ver = (& node --version 2>$null)
    Write-Host "[OK] Node.js instalado correctamente: $ver" -ForegroundColor Green
    return $nodeCmd.Source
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

Write-Host ""
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  LexMX MCP — Instalador para Claude Desktop en Windows" -ForegroundColor Cyan
Write-Host "  Legislación de México (33 jurisdicciones) + SCJN + DH" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Determinar modo efectivo y verificar Node.js cuando corresponda
$useExe = -not [string]::IsNullOrWhiteSpace($ExePath)
$effectiveMode = if ($useExe) { "local" } else { $Mode }

$nodeBin = "node"
if (-not $useExe -and -not $SkipNodeCheck) {
    $nodeBin = Ensure-NodeInstalled
}

# 2. Preparar directorio local de datos SQLite
if (-not (Test-Path -LiteralPath $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}

# 3. Construir entrada MCP para LexMX
$envObj = [ordered]@{
    LEXGRO_DATA_DIR = $DataDir
}

if ($useExe) {
    $resolvedExe = [System.IO.Path]::GetFullPath($ExePath)
    $lexmxEntry = [ordered]@{
        command = $resolvedExe
        args    = [string[]]@()
        env     = $envObj
    }
    Write-Host "[INFO] Modo seleccionado: Ejecutable nativo ($resolvedExe)" -ForegroundColor Cyan
} elseif ($effectiveMode -eq "local") {
    if ([string]::IsNullOrWhiteSpace($ScriptPath)) {
        $candidate1 = Join-Path $PSScriptRoot "..\dxt\dist\index.mjs"
        $candidate2 = Join-Path $PSScriptRoot "index.mjs"
        if (Test-Path -LiteralPath $candidate1) {
            $ScriptPath = (Resolve-Path -LiteralPath $candidate1).Path
        } elseif (Test-Path -LiteralPath $candidate2) {
            $ScriptPath = (Resolve-Path -LiteralPath $candidate2).Path
        } else {
            throw "En -Mode local debes indicar -ExePath o -ScriptPath apuntando a index.mjs."
        }
    } else {
        $ScriptPath = [System.IO.Path]::GetFullPath($ScriptPath)
    }

    $lexmxEntry = [ordered]@{
        command = $nodeBin
        args    = [string[]]@($ScriptPath)
        env     = $envObj
    }
    Write-Host "[INFO] Modo seleccionado: Servidor local Node.js ($ScriptPath)" -ForegroundColor Cyan
} else {
    # En Windows, invocar npx a través de cmd /c evita errores ENOENT en Claude Desktop
    $lexmxEntry = [ordered]@{
        command = "cmd"
        args    = [string[]]@("/c", "npx", "-y", "github:Esauromano/lexmx-mcp")
        env     = $envObj
    }
    Write-Host "[INFO] Modo seleccionado: npx vía cmd /c (github:Esauromano/lexmx-mcp)" -ForegroundColor Cyan
}

# 4. Leer y fusionar claude_desktop_config.json preservando todos los servidores previos
$configObj = $null
if (Test-Path -LiteralPath $ConfigPath) {
    $backupPath = "$ConfigPath.bak-lexmx"
    Copy-Item -LiteralPath $ConfigPath -Destination $backupPath -Force
    Write-Host "[OK] Respaldo creado en: $backupPath" -ForegroundColor Green

    $rawJson = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
    if (-not [string]::IsNullOrWhiteSpace($rawJson)) {
        try {
            $configObj = $rawJson | ConvertFrom-Json
        } catch {
            throw "El archivo existente '$ConfigPath' no contiene JSON válido. Revisa el respaldo '$backupPath'. Detalle: $($_.Exception.Message)"
        }
    }
}

if ($null -eq $configObj) {
    $configObj = New-Object PSObject
}

if (-not ($configObj.PSObject.Properties.Name -contains "mcpServers") -or $null -eq $configObj.mcpServers) {
    $configObj | Add-Member -MemberType NoteProperty -Name "mcpServers" -Value (New-Object PSObject) -Force
}

$configObj.mcpServers | Add-Member -MemberType NoteProperty -Name "lexmx" -Value $lexmxEntry -Force

# 5. Guardar JSON en UTF-8 SIN BOM
$jsonOut = ($configObj | ConvertTo-Json -Depth 12) + "`n"
Write-Utf8NoBom -Path $ConfigPath -Content $jsonOut

Write-Host "[OK] Configuración actualizada (UTF-8 sin BOM): $ConfigPath" -ForegroundColor Green
Write-Host "[OK] Directorio de corpus local: $DataDir" -ForegroundColor Green
Write-Host ""
Write-Host "Siguiente paso:" -ForegroundColor Yellow
Write-Host "  1. Cierra completamente Claude Desktop (incluyendo el ícono en la bandeja del sistema)." -ForegroundColor White
Write-Host "  2. Vuelve a abrir Claude Desktop y verifica las 7 herramientas de 'lexmx'." -ForegroundColor White
Write-Host "  3. Listo al instante: consulta en vivo a https://esauromano-lexmx.hf.space/api/mcp (sin descargar bases)." -ForegroundColor White
Write-Host ""

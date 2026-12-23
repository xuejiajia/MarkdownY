$ErrorActionPreference = "Stop"

$BuildDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $BuildDir

$Csc = Join-Path $env:SystemRoot "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $Csc)) {
    $Csc = Join-Path $env:SystemRoot "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if (-not (Test-Path -LiteralPath $Csc)) {
    Write-Host "[ERROR] Could not find .NET Framework csc.exe" -ForegroundColor Red
    exit 1
}

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Building standalone MarkdownY.exe ..." -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan
Write-Host ""

$IconScript = Join-Path $BuildDir "make_icon.ps1"
$IconPath = Join-Path $BuildDir "MarkdownY.ico"
$FaviconPath = Join-Path $Root "app\favicon.ico"
Write-Host "[1/2] Generating icon: $IconPath"
& $IconScript -OutPath $IconPath
Copy-Item -LiteralPath $IconPath -Destination $FaviconPath -Force

$DocsDir = Join-Path $Root "docs"
$WelcomeDoc = Get-ChildItem -LiteralPath $DocsDir -Filter "*.md" -ErrorAction SilentlyContinue | Select-Object -First 1

$OutExe = Join-Path $Root "MarkdownY.exe"
$OldExeBackup = Join-Path $BuildDir "MarkdownY.running.old"
if (Test-Path -LiteralPath $OldExeBackup) {
    Remove-Item -LiteralPath $OldExeBackup -Force -ErrorAction SilentlyContinue
}
if (Test-Path -LiteralPath $OutExe) {
    try {
        $probe = [System.IO.File]::Open($OutExe, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $probe.Close()
    } catch {
        Write-Host "[INFO] MarkdownY.exe is currently running; staging hot-replace backup ..." -ForegroundColor Yellow
        Move-Item -LiteralPath $OutExe -Destination $OldExeBackup -Force
    }
}
$SourceCs = Join-Path $BuildDir "MarkdownY.cs"

$ArgsList = @(
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/platform:anycpu",
    "/codepage:65001",
    "/utf8output",
    "/out:$OutExe",
    "/r:System.dll",
    "/r:System.Core.dll",
    "/r:System.Drawing.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.Web.Extensions.dll",
    "/r:Microsoft.VisualBasic.dll",
    ("/resource:" + (Join-Path $Root "app\index.html") + ",index.html"),
    ("/resource:" + $FaviconPath + ",favicon.ico"),
    ("/resource:" + (Join-Path $Root "app\css\style.css") + ",css/style.css"),
    ("/resource:" + (Join-Path $Root "app\js\highlighter.js") + ",js/highlighter.js"),
    ("/resource:" + (Join-Path $Root "app\js\math.js") + ",js/math.js"),
    ("/resource:" + (Join-Path $Root "app\js\diagram.js") + ",js/diagram.js"),
    ("/resource:" + (Join-Path $Root "app\js\graph.js") + ",js/graph.js"),
    ("/resource:" + (Join-Path $Root "app\js\markdown.js") + ",js/markdown.js"),
    ("/resource:" + (Join-Path $Root "app\js\app.js") + ",js/app.js")
)

if ($WelcomeDoc) {
    $ArgsList += ("/resource:" + $WelcomeDoc.FullName + ",welcome.md")
}

if (Test-Path -LiteralPath $IconPath) {
    $ArgsList += "/win32icon:$IconPath"
}

$ArgsList += $SourceCs

Write-Host "[2/2] Compiling C# and embedding resources ..."
& $Csc @ArgsList
$code = $LASTEXITCODE

if ($code -ne 0 -or -not (Test-Path -LiteralPath $OutExe)) {
    Write-Host ""
    Write-Host "[FAILED] Build failed with exit code $code." -ForegroundColor Red
    exit $code
}

$fi = Get-Item -LiteralPath $OutExe
$sizeKb = [Math]::Round($fi.Length / 1024, 1)
Write-Host ""
Write-Host "==================================================" -ForegroundColor Green
Write-Host "  SUCCESS! Generated: $OutExe ($sizeKb KB)" -ForegroundColor Green
Write-Host "==================================================" -ForegroundColor Green

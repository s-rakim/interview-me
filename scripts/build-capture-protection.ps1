param(
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\src\main\native\CaptureProtection.cs'
$output = Join-Path $PSScriptRoot '..\src\main\native\CaptureProtection.exe'
if (-not $Force -and (Test-Path $output) -and (Get-Item $output).LastWriteTimeUtc -ge (Get-Item $source).LastWriteTimeUtc) {
    Write-Host "Capture protection helper is up to date: $output"
    exit 0
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $compiler)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path $compiler)) { throw 'The Windows .NET Framework C# compiler was not found.' }
& $compiler /nologo /optimize+ /target:exe /platform:x64 /out:$output `
    /reference:System.dll /reference:System.Windows.Forms.dll $source
if ($LASTEXITCODE -ne 0) { throw "Building $output failed with exit code $LASTEXITCODE" }
Write-Host "Built capture protection helper: $output"

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\tests\native\CaptureVerifier.cs'
$output = Join-Path $PSScriptRoot '..\tests\native\CaptureVerifier.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $compiler)) { throw 'The Windows .NET Framework C# compiler was not found.' }
& $compiler /nologo /optimize- /debug:full /target:exe /platform:x64 /out:$output `
    /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll $source
if ($LASTEXITCODE -ne 0) { throw "Building $output failed with exit code $LASTEXITCODE" }
Write-Host "Built capture verifier: $output"

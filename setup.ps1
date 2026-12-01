# InterviewMe setup for Windows.
#
#   powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Install
#
# Installs dependencies, downloads Electron, optionally imports your API keys
# from an existing OpenCluely install and runs the self-test.
#   -Install           also builds the Windows installer and installs the app,
#                      so it appears in the Start menu and on the desktop.
#   -ImportOpenCluely  copy your Gemini key from an OpenCluely install.
#   -SkipSelfTest      skip the self-test.
#   -NoStart           don't open the app at the end.
param(
    [switch]$Install,
    [switch]$ImportOpenCluely,
    [switch]$SkipSelfTest,
    [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

function Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }

Step 'Checking Node.js'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host 'Node.js is not installed. Install Node 22 or newer from https://nodejs.org and run this again.' -ForegroundColor Red
    exit 1
}
$version = (node --version).TrimStart('v')
$major = [int]($version.Split('.')[0])
$minor = [int]($version.Split('.')[1])
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 12)) {
    Write-Host "Node $version is too old. Electron needs Node 22.12 or newer." -ForegroundColor Red
    exit 1
}
Write-Host "Node $version OK"

Step 'Installing dependencies (npm install)'
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }

Step 'Downloading the Electron runtime'
node node_modules/electron/install.js
if ($LASTEXITCODE -ne 0) { throw 'Electron download failed' }

if (-not (Test-Path 'assets/icon.png')) {
    Step 'Generating icons'
    node scripts/make-icons.js
}

if (-not (Test-Path 'assets/selftest.wav')) {
    Step 'Creating the self-test audio clip'
    Add-Type -AssemblyName System.Speech
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $synth.SetOutputToWaveFile((Join-Path $PSScriptRoot 'assets/selftest.wav'), $format)
    $synth.Speak('Can you tell me about a time you had to deal with a difficult stakeholder, and what was the outcome?')
    $synth.Dispose()
}

$electron = Join-Path $PSScriptRoot 'node_modules/electron/dist/electron.exe'
$importArg = @()
if ($ImportOpenCluely) { $importArg = @('--import-opencluely') }

if (-not $SkipSelfTest) {
    Step 'Running the self-test (screen capture, AI answer, transcription)'
    & $electron . --selftest @importArg
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'Some checks failed. If it says "no key", open the app and add a key in Home -> AI models.' -ForegroundColor Yellow
    }
    $importArg = @()
}

if ($Install) {
    Step 'Building the Windows installer (first build downloads ~50 MB of tools)'
    npm run dist:win
    if ($LASTEXITCODE -ne 0) { throw 'Building the installer failed' }
    $appVersion = (Get-Content package.json -Raw | ConvertFrom-Json).version
    $installer = Join-Path $PSScriptRoot "dist/InterviewMe-Setup-$appVersion.exe"
    if (-not (Test-Path $installer)) { throw "Installer not found at $installer" }

    Step 'Closing any running copy of InterviewMe'
    Get-Process InterviewMe -ErrorAction SilentlyContinue | Stop-Process -Force
    Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
        Where-Object { $_.ExecutablePath -like "$PSScriptRoot*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1

    Step 'Installing InterviewMe for your user account'
    $proc = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait
    if ($proc.ExitCode -ne 0) { throw "The installer exited with code $($proc.ExitCode)" }
    $installed = Join-Path $env:LOCALAPPDATA 'Programs\InterviewMe\InterviewMe.exe'
    Write-Host "Installed to $installed"
    Write-Host 'Find it in the Start menu as "InterviewMe" (there is a desktop shortcut too).'

    if (-not $NoStart) {
        Step 'Starting InterviewMe'
        Start-Process -FilePath $installed
        Write-Host 'The overlay appears at the top of your screen. Ctrl+\ shows/hides it, Ctrl+Enter asks about your screen.'
    }
} elseif (-not $NoStart) {
    Step 'Starting InterviewMe'
    Start-Process -FilePath $electron -ArgumentList (@('.') + $importArg) -WorkingDirectory $PSScriptRoot
    Write-Host 'The overlay appears at the top of your screen. Ctrl+\ shows/hides it, Ctrl+Enter asks about your screen.'
    Write-Host 'Tip: run .\setup.ps1 -Install to put InterviewMe in the Start menu.'
}

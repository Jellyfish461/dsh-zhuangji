#Requires -Version 5.1
<#
  check-doc-links.ps1 -- Verify every relative *.md link inside the repo resolves.

  WHY
    docs/ is split into design/ exec/ archive/. Moving a doc silently breaks the
    relative links pointing at it, and markdown gives no warning -- you only find
    out when someone clicks. This catches it before commit.

  USAGE
    powershell -ExecutionPolicy Bypass -File tools\check-doc-links.ps1
    # exit code 0 = all good, 1 = broken links found
#>
[CmdletBinding()]
param(
    [string] $Root
)

$ErrorActionPreference = 'Stop'

# NOTE: $PSScriptRoot is NOT populated yet while parameter defaults are being
# evaluated on Windows PowerShell 5.1, so resolve it here in the body instead
# of in the param() block. (Symptom if you move it back: "Cannot bind argument
# to parameter 'Path' because it is an empty string.")
if (-not $Root) {
    if ($PSScriptRoot) { $Root = Split-Path -Parent $PSScriptRoot }
    elseif ($MyInvocation.MyCommand.Path) { $Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path) }
    else { $Root = (Get-Location).Path }
}

if (-not (Test-Path -LiteralPath $Root)) { Write-Host "root not found: $Root" -ForegroundColor Red; exit 1 }

# Scan every *.md in the repo (excluding node_modules) -- this covers the
# root README.md and AGENTS.md too, not just docs/.
$files = @(
    Get-ChildItem -LiteralPath $Root -Recurse -Filter '*.md' -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '\\node_modules\\' }
)

$total  = 0
$broken = @()

foreach ($f in $files) {
    $text = [IO.File]::ReadAllText($f.FullName, [Text.Encoding]::UTF8)
    foreach ($m in [regex]::Matches($text, '\]\(([^)\s]+\.md)(?:#[^)]*)?\)')) {
        $rel = $m.Groups[1].Value
        if ($rel -match '^(https?:|mailto:)') { continue }
        $total++
        $target = Join-Path $f.DirectoryName $rel
        if (-not (Test-Path -LiteralPath $target)) {
            $broken += [pscustomobject]@{
                File   = $f.FullName.Substring($Root.Length).TrimStart('\')
                Target = $rel
            }
        }
    }
}

Write-Host "checked $total markdown links across $($files.Count) files"

if ($broken.Count -eq 0) {
    Write-Host "OK -- all links resolve" -ForegroundColor Green
    exit 0
}

Write-Host "BROKEN: $($broken.Count)" -ForegroundColor Red
foreach ($b in $broken) {
    Write-Host ("  {0}" -f $b.File) -ForegroundColor Yellow
    Write-Host ("      -> {0}" -f $b.Target)
}
exit 1

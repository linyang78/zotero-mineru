param([string]$Cache = (Join-Path $PSScriptRoot '.work'), [switch]$Verify)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$directory = Join-Path $PSScriptRoot '.local\caj2pdf'
$exe = Join-Path $directory 'caj2pdf.exe'
$exeHash = '0F3D6F51B0E57128FEDA24104509672BB083E37282C65106D82856C26DA77E04'
if ((Test-Path -LiteralPath $exe) -and (Get-FileHash -LiteralPath $exe).Hash -eq $exeHash) { return }

$archive = 'caj2pdf-v0.8.1-x86_64-pc-windows-msvc.zip'
if ($Verify) { throw 'Missing or damaged CAJ converter.' }
$zip = Join-Path $cache $archive
$hash = '28E33CDBF637A3177F7C96A9408D9512D1F6B13A94FED7204C83E6464A515EB6'
if (!(Test-Path -LiteralPath $zip) -or (Get-FileHash -LiteralPath $zip).Hash -ne $hash) {
    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/rwv/caj2pdf-rust/releases/download/v0.8.1/$archive" -OutFile $zip -TimeoutSec 300
}
if ((Get-FileHash -LiteralPath $zip).Hash -ne $hash) { throw 'checksum' }
Expand-Archive -LiteralPath $zip -DestinationPath $directory -Force
if ((Get-FileHash -LiteralPath $exe).Hash -ne $exeHash) { throw 'checksum' }

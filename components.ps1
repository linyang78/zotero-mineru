param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][ValidateSet('local','full','notebook','cloud')][string]$Plan,
    [Parameter(Mandatory)][ValidateSet('install','verify','repair','update','uninstall','rollback')][string]$Action,
    [ValidateSet('huggingface','modelscope')][string]$Source = 'huggingface',
    [string]$Cli,
    [switch]$ReuseService,
    [switch]$WithCaj,
    [switch]$WithNotebook,
    [Parameter(Mandatory)][string]$State
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# PowerShell 7 hosts may pass incompatible modules to the Windows PowerShell installer.
$previousModulePath = $env:PSModulePath
$env:PSModulePath = "$PSHOME\Modules"
$utf8 = [Text.UTF8Encoding]::new($false)
$result = @{ step='check'; done=$false; ok=$false; message=''; service=''; cli='' }

function Write-ComponentJson($path, $value, $backup = [NullString]::Value) {
    $temp = "$path.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temp, ($value | ConvertTo-Json -Compress), $utf8)
        if (![IO.File]::Exists($path)) { [IO.File]::Move($temp, $path); return }
        # Status polling can hold a Windows sharing lock during an atomic replace.
        for ($attempt = 0; ; $attempt++) {
            try { [IO.File]::Replace($temp, $path, $backup); return }
            catch {
                if (($_.Exception.GetBaseException().HResult -band 65535) -notin @(32,33,1175)) { throw }
                if ($attempt -ge 5) { throw 'busy' }
                [Threading.Thread]::Sleep(80)
            }
        }
    } finally { [IO.File]::Delete($temp) }
}

function Set-ComponentStep($name) {
    if ([IO.File]::Exists("$State.cancel")) { throw 'cancelled' }
    $result.step = $name
    Write-ComponentJson $State $result
}

function Read-ComponentManifest($file) {
    $record = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    foreach ($name in 'service','serviceVersion','cli','cliVersion') {
        if ($record.$name -isnot [string]) { throw 'incompatible' }
    }
    if ([bool]$record.service -ne [bool]$record.serviceVersion -or
        [bool]$record.cli -ne [bool]$record.cliVersion -or
        ($record.cli -and $record.cliVersion -ne '0.21.3')) { throw 'incompatible' }
    $prefix = '^' + [regex]::Escape("$base\")
    if (($record.service -and $record.service -notmatch ($prefix + 's-[0-9a-f]{8}$')) -or
        ($record.cli -and $record.cli -notmatch ($prefix + 'n-[0-9a-f]{8}\\Scripts\\nlm\.exe$'))) {
        throw 'Invalid component path'
    }
    if ($record.service -and ($record.serviceVersion -notmatch '^\d+\.\d+\.\d+$' -or
        ($record.apiVersion -and $record.apiVersion -ne 1) -or
        ($record.edition -and $record.edition -notin @('local','cloud')))) { throw 'incompatible' }
    return $record
}

function Get-ComponentUV {
    $hash = '4075A09490327D2BEDFACC807FA48252FB93647C5BD7EF28F00E579160EA3FB5'
    $installed = Get-Command uv.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($installed -and (Get-FileHash -LiteralPath $installed.Source).Hash -eq $hash) {
        return $installed.Source
    }
    $directory = Join-Path $cache 'uv-0.13.1'
    $exe = Join-Path $directory 'uv.exe'
    if (!(Test-Path -LiteralPath $exe)) {
        $archive = "$directory.zip"
        $checksum = '3B2661A463A5BAEA7F5076EA2B25AB71D77F36A6C0D809E5350651792F80A672'
        if (!(Test-Path -LiteralPath $archive) -or (Get-FileHash -LiteralPath $archive).Hash -ne $checksum) {
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 180 -OutFile $archive -Uri 'https://github.com/astral-sh/uv/releases/download/0.13.1/uv-x86_64-pc-windows-msvc.zip'
        }
        if ((Get-FileHash -LiteralPath $archive).Hash -ne $checksum) { throw 'checksum' }
        Expand-Archive -LiteralPath $archive -DestinationPath $directory
    }
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $hash) { throw 'checksum' }
    return $exe
}

function Invoke-ComponentProcess($exe, [string[]]$arguments, $directory) {
    # Only fixed arguments and validated local file paths are passed to the executable.
    $start = [Diagnostics.ProcessStartInfo]::new($exe, ('"' + ($arguments -join '" "') + '"'))
    $start.WorkingDirectory = $directory
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($start)
    $out = $process.StandardOutput.ReadToEndAsync()
    $err = $process.StandardError.ReadToEndAsync()
    while (!$process.WaitForExit(500)) {
        if ([IO.File]::Exists("$State.cancel")) {
            $process.Kill()
            $process.WaitForExit()
            throw 'cancelled'
        }
    }
    if ($process.ExitCode) {
        if ($err.Result.Trim() -match '^update:(busy|auth|external|incompatible|probe)$') { throw $Matches[1] }
        if ($err.Result -match 'hash mismatch|does not match hash|integrity check failed|damaged model') { throw 'checksum' }
        if ($err.Result -match 'Permission denied|Access is denied') { throw 'permission' }
        if ($err.Result -match 'No space left|disk full') { throw 'space' }
        throw "Failed at $($result.step)"
    }
}

function New-ComponentEnvironment($folder, $lock, $step) {
    Set-ComponentStep 'python'
    Invoke-ComponentProcess $uv @('venv','--managed-python','--python','3.12.15',$folder) $base
    Set-ComponentStep $step
    $options = @('pip','install','--python',"$folder\Scripts\python.exe",'--require-hashes','-r',"$PSScriptRoot\$lock")
    if ($lock -eq 'gpu.lock') { $options += '--torch-backend=cu130' }
    else { $options += '--only-binary=:all:' }
    Invoke-ComponentProcess $uv $options $base
}

function Invoke-ServiceCheck($record, $mode, $runner = $record.service) {
    $folder = $record.service
    $python = "$runner\.venv\Scripts\python.exe"
    $working = if ($mode -eq 'probe') { $folder } else { $PSScriptRoot }
    $target = if ($mode -eq 'probe') { $record.serviceVersion } else { $folder }
    Invoke-ComponentProcess $python @('-I','-B','-X','utf8',"$PSScriptRoot\service_update.py",$mode,$target) $working
}

function Test-ComponentService($record, $install) {
    $folder = $record.service
    $python = "$folder\.venv\Scripts\python.exe"
    $light = $record.edition -eq 'cloud'
    if ($light -ne [IO.File]::Exists("$folder\.local\cloud-only")) { throw 'incompatible' }
    if (!$light) {
        Set-ComponentStep 'cuda'
        Invoke-ComponentProcess $python @('-B','-X','utf8','-c','from engine import prepare_cuda; prepare_cuda()') $folder
        Set-ComponentStep 'models'
        $options = @('-B','-X','utf8','download.py','--source',$Source)
        if (!$install) { $options += '--verify' }
        Invoke-ComponentProcess $python $options $folder
    }
    if (!$light -or $record.caj) {
        Set-ComponentStep 'caj'
        & "$folder\install-caj.ps1" -Cache $cache -Verify:(!$install)
    }
    Set-ComponentStep 'verify'
    Invoke-ServiceCheck $record 'probe'
}

function Test-ComponentCLI($path) {
    Set-ComponentStep 'verify'
    $scripts = Split-Path -Parent $path
    if (!(Test-Path -LiteralPath "$scripts\..\Lib\site-packages\notebooklm_mcp_cli-0.21.3.dist-info\METADATA")) {
        throw 'Invalid CLI version'
    }
    Invoke-ComponentProcess $path @('login','--help') $base
}

try {
    if ($State -notmatch '^[a-z]:\\' -or $Root -notmatch '^[a-z]:\\' -or $Root -match '[*?"<>|]') {
        throw 'Invalid local path'
    }
    Set-ComponentStep 'check'
    $base = [IO.Path]::GetFullPath((Join-Path $Root 'ZoteroMinerU'))
    $active = Join-Path $base 'active.json'
    $previous = Join-Path $base 'previous.json'
    $cache = Join-Path $base 'cache'
    $cloud = $Plan -eq 'cloud'
    $service = $Plan -ne 'notebook' -and !$ReuseService
    $notebook = ($Plan -in @('full','notebook') -or ($cloud -and $WithNotebook)) -and !$Cli
    if ($Cli -and ($Cli -notmatch '^[a-z]:\\.+\\nlm\.exe$' -or ![IO.File]::Exists($Cli))) { throw 'Invalid CLI path' }
    if ($Action -ne 'install' -and ![IO.File]::Exists($active)) { throw 'No managed components' }
    [IO.Directory]::CreateDirectory($base) | Out-Null
    try { $lock = [IO.File]::Open("$base\installer.lock", 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw 'busy' }
    $current = [pscustomobject]@{service=''; cli=''; serviceVersion=''; cliVersion=''}
    if ([IO.File]::Exists($active)) { $current = Read-ComponentManifest $active }
    $next = $current.psobject.Copy()
    $upgrade = !$cloud -and $current.edition -eq 'cloud' -and $Action -eq 'install'
    if ($service -and $Action -ne 'rollback' -and $current.service -and !$upgrade -and
        $cloud -ne ($current.edition -eq 'cloud')) { throw 'incompatible' }
    if ($Action -eq 'rollback') {
        $next = Read-ComponentManifest $previous
        if ($next.service -and $next.service -ne $current.service) { Test-ComponentService $next $false }
        if ($next.cli) { Test-ComponentCLI $next.cli }
    } elseif ($Action -eq 'uninstall') {
        # Remove managed registrations only. Keep versions for undo and preserve linked files.
        if ($service) {
            $next.service = ''; $next.serviceVersion = ''
            $next.psobject.Properties.Remove('apiVersion')
            $next.psobject.Properties.Remove('modelVersion')
            $next.psobject.Properties.Remove('edition')
            $next.psobject.Properties.Remove('caj')
        }
        if ($notebook) { $next.cli = ''; $next.cliVersion = '' }
    } else {
        if ($Action -ne 'install' -and (($service -and !$current.service) -or ($notebook -and !$current.cli))) {
            throw 'Missing managed component'
        }
        $replace = $Action -in @('update','repair')
        $addCaj = $cloud -and $WithCaj -and !$current.caj -and $Action -eq 'install'
        $newService = $service -and (!$current.service -or $replace -or $upgrade -or $addCaj)
        $newCli = $notebook -and (!$current.cli -or $replace)
        if ($newService) {
            $version = ([IO.File]::ReadAllText("$PSScriptRoot\zotero\manifest.json") | ConvertFrom-Json).version
            if ($current.service) {
                $replaceWithdrawn = $Action -eq 'update' -and $current.serviceVersion -eq '3.0.0' -and $version -eq '2.6.1'
                if ([version]$current.serviceVersion -gt [version]$version -and !$replaceWithdrawn) { throw 'incompatible' }
                $deferCheck = $Action -eq 'repair' -or ![IO.File]::Exists("$($current.service)\.venv\Scripts\python.exe")
                if (!$deferCheck) { Invoke-ServiceCheck $current 'check' }
            }
        }
        if ($newService -or $newCli) {
            $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($base))
            $required = if ($cloud) { 1GB } else { 20GB }
            if ($drive.AvailableFreeSpace -lt ($required * [int]$newService + 1GB * [int]$newCli)) { throw 'space' }
            Set-ComponentStep 'bootstrap'
            [IO.Directory]::CreateDirectory($cache) | Out-Null
            $uv = Get-ComponentUV
            $env:UV_NO_CONFIG = '1'
            $env:UV_HTTP_TIMEOUT = '300'
            $env:UV_LINK_MODE = 'copy'
            $id = [Guid]::NewGuid().ToString('N').Substring(0,8)
        }
        if ($newService) {
            $folder = Join-Path $base "s-$id"
            New-Item -ItemType Directory -Path $folder | Out-Null
            Get-ChildItem -LiteralPath $PSScriptRoot -File | Where-Object {
                $_.Extension -in @('.py','.cmd','.ps1','.lock') -or $_.Name -in @('requirements.txt','models.sha256')
            } | Copy-Item -Destination $folder
            [IO.Directory]::CreateDirectory("$folder\zotero") | Out-Null
            Copy-Item -LiteralPath "$PSScriptRoot\zotero\manifest.json","$PSScriptRoot\zotero\qa_documents.py" -Destination "$folder\zotero"
            [IO.Directory]::CreateDirectory("$folder\agentero") | Out-Null
            Copy-Item -LiteralPath "$PSScriptRoot\agentero\bridge.py","$PSScriptRoot\agentero\configure.py" -Destination "$folder\agentero"
            $target = [IO.Directory]::CreateDirectory("$base\outputs")
            New-Item -ItemType Junction -Path "$folder\outputs" -Target $target.FullName | Out-Null
            [IO.Directory]::CreateDirectory("$folder\.local") | Out-Null
            if ($cloud) {
                [IO.File]::WriteAllText("$folder\.local\cloud-only", '1', $utf8)
                New-ComponentEnvironment "$folder\.venv" 'cloud.lock' 'dependencies'
            } else {
                $target = [IO.Directory]::CreateDirectory("$base\models-4.5.6")
                New-Item -ItemType Junction -Path "$folder\models" -Target $target.FullName | Out-Null
                New-ComponentEnvironment "$folder\.venv" 'gpu.lock' 'dependencies'
            }
            [IO.File]::WriteAllText("$folder\.local\installation-id", [Guid]::NewGuid().ToString('N'), $utf8)
            if ($current.service) {
                # A damaged installation cannot check itself. Keep the active directory as the guard target.
                if ($deferCheck) {
                    Set-ComponentStep 'check'
                    Invoke-ServiceCheck $current 'check' $folder
                }
                foreach ($name in @('scheduler.json','gpu-profile.json')) {
                    $config = "$($current.service)\.local\$name"
                    if ([IO.File]::Exists($config)) { Copy-Item -LiteralPath $config -Destination "$folder\.local" }
                }
            }
            $next.service = $folder
            $next.serviceVersion = $version
            $next | Add-Member -NotePropertyMembers @{
                apiVersion = 1
                edition = if ($cloud) { 'cloud' } else { 'local' }
                caj = !$cloud -or $WithCaj -or $current.caj
                modelVersion = if ($cloud) { '' } else { '4.5.6+2605' }
            } -Force
        }
        if ($service) { Test-ComponentService $next $newService }
        if ($newCli) {
            $folder = Join-Path $base "n-$id"
            if (Test-Path -LiteralPath $folder) { throw 'Version directory already exists' }
            New-ComponentEnvironment $folder 'notebook.lock' 'notebook'
            $next.cli = "$folder\Scripts\nlm.exe"
            $next.cliVersion = '0.21.3'
        }
        if ($notebook) { Test-ComponentCLI $next.cli }
    }
    if (($next | ConvertTo-Json) -ne ($current | ConvertTo-Json)) {
        Set-ComponentStep 'activate'
        if ($current.service -and $next.service -ne $current.service) {
            $runner = if ($next.service) { $next.service } else { $current.service }
            Invoke-ServiceCheck $current 'stop' $runner
        }
        if (![IO.File]::Exists($active)) { Write-ComponentJson $previous $current }
        Write-ComponentJson $active $next $previous
    }
    $result.service = $next.service
    $result.cli = if ($Cli) { $Cli } else { $next.cli }
    $result.step = 'done'
    $result.ok = $true
} catch {
    $result.message = $result.step
    if ($_.Exception.Message -in @('space','checksum','permission','busy','auth','external','incompatible','probe')) {
        $result.message = $_.Exception.Message
    }
    if ($_.Exception -is [UnauthorizedAccessException] -or $_.Exception.InnerException -is [UnauthorizedAccessException]) {
        $result.message = 'permission'
    }
    $result.step = if ($_.Exception.Message -eq 'cancelled') { 'cancelled' } else { 'failed' }
} finally {
    if ($lock) { $lock.Dispose() }
    $result.done = $true
    try { Write-ComponentJson $State $result }
    finally { $env:PSModulePath = $previousModulePath }
}
if (!$result.ok) { exit 1 }

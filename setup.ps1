$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (Test-Path -LiteralPath '.local\cloud-only') { throw 'Use Components in Zotero to add local GPU support to a managed cloud installation.' }
if (!(Test-Path .venv\Scripts\python.exe)) {
    uv venv --python 3.12
    if ($LASTEXITCODE) { throw 'Python 3.12 setup failed' }
}
$env:UV_HTTP_TIMEOUT = '300'
uv pip install --python .venv\Scripts\python.exe --torch-backend=cu130 --require-hashes -r gpu.lock
if ($LASTEXITCODE) { throw 'GPU dependencies failed' }
.venv\Scripts\python.exe -c "from engine import prepare_cuda; print(prepare_cuda())"
if ($LASTEXITCODE) { throw 'CUDA unavailable' }
& "$PSScriptRoot\install-caj.ps1"
if (Test-Path -LiteralPath zotero\build.py) {
    .venv\Scripts\python.exe zotero\build.py
    if ($LASTEXITCODE) { throw 'XPI build failed' }
}

# Keep the user's normal proxy settings outside the download process.
.venv\Scripts\python.exe download.py
if ($LASTEXITCODE) { throw 'Model download or verification failed' }

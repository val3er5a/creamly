#requires -Version 7.0
param(
    [string]$RunName = (Get-Date -Format 'yyyyMMdd-HHmmss'),
    [string]$PgBin = 'C:\Program Files\PostgreSQL\18\bin'
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($RunName -notmatch '^[a-zA-Z0-9][a-zA-Z0-9-]*$') { throw 'Недопустимое имя прогона.' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$run = Join-Path $root ".local/integration/$RunName"
if (Test-Path -LiteralPath $run) { throw "Каталог прогона уже существует: $run" }
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules/playwright/package.json'))) {
    throw 'Установите зависимости командой npm ci --prefix tests/integration.'
}
$evidence = (New-Item -ItemType Directory -Path (Join-Path $run 'protocols')).FullName
$dev = (New-Item -ItemType Directory -Path (Join-Path $run 'development')).FullName
$clean = (New-Item -ItemType Directory -Path (Join-Path $run 'production')).FullName
$vite = Join-Path $root 'node_modules/vite/bin/vite.js'
$node = (Get-Command node).Source
$processes = [Collections.Generic.List[Diagnostics.Process]]::new()
$databases = [Collections.Generic.List[object]]::new()
$oldPort = $env:PORT
$oldOrigin = $env:APP_ORIGIN
$testVariables = @('CREAMLY_TEST_ORIGIN', 'CREAMLY_TEST_CREDENTIALS', 'CREAMLY_TEST_DB_PORT',
                   'CREAMLY_TEST_AUTH_PORT', 'CREAMLY_TEST_EVIDENCE')
$previousTestEnvironment = @{}
$failures = [Collections.Generic.List[string]]::new()
$devDbPort = 55583
$prodDbPort = 55584
$devApiPort = 55304
$clientPort = 55176
$prodPort = 55305
$authPort = 55302

function Copy-App([string]$target) {
    foreach ($path in @('database', 'server/src', 'server/catalog-images', 'server/package.json',
                         'client/src', 'client/public', 'client/vite.config.js', 'client/index.html', 'client/package.json')) {
        $destination = Join-Path $target $path
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $destination) | Out-Null
        Copy-Item -LiteralPath (Join-Path $root $path) -Destination $destination -Recurse
    }
}

function Write-Protocol([string]$id, [scriptblock]$command) {
    $log = Join-Path $evidence "$id.log"
    "START $([DateTimeOffset]::Now.ToString('o')) | $id" | Set-Content -LiteralPath $log -Encoding utf8
    try {
        & $command *>> $log
        "END $([DateTimeOffset]::Now.ToString('o')) | PASS" | Add-Content -LiteralPath $log
        Write-Host "PASS $id"
    } catch {
        $_ | Out-String | Add-Content -LiteralPath $log
        "END $([DateTimeOffset]::Now.ToString('o')) | FAIL" | Add-Content -LiteralPath $log
        $failures.Add($id)
        Write-Host "FAIL $id"
        throw
    }
}

function Invoke-Node([string[]]$arguments) {
    & $node @arguments
    if ($LASTEXITCODE -ne 0) { throw "Node завершился с кодом $LASTEXITCODE" }
}

function Start-Node([string]$where, [string[]]$arguments, [string]$name) {
    $options = @{
        FilePath = $node
        WorkingDirectory = $where
        ArgumentList = $arguments
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = (Join-Path $evidence "$name.out")
        RedirectStandardError = (Join-Path $evidence "$name.err")
    }
    $processes.Add((Start-Process @options))
}

function SetUp-Database([string]$id, [string]$where, [int]$port) {
    $databases.Add(@{ Script = (Join-Path $where 'database/local.ps1'); Port = $port })
    $log = Join-Path $evidence "$id.log"
    "START $([DateTimeOffset]::Now.ToString('o')) | $id" | Set-Content -LiteralPath $log -Encoding utf8
    try {
        & $databases[-1].Script -Action Setup -Port $port -PgBin $PgBin
        $sqlLog = Join-Path $where ".local/postgres-$port/verification.log"
        Get-Content -LiteralPath $sqlLog | Add-Content -LiteralPath $log
        "END $([DateTimeOffset]::Now.ToString('o')) | PASS" | Add-Content -LiteralPath $log
        Write-Host "PASS $id"
    } catch {
        $_ | Out-String | Add-Content -LiteralPath $log
        "END $([DateTimeOffset]::Now.ToString('o')) | FAIL" | Add-Content -LiteralPath $log
        throw
    }
}

try {
    Copy-App $dev
    Copy-App $clean
    foreach ($name in $testVariables) {
        $previousTestEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    $env:CREAMLY_TEST_ORIGIN = "http://127.0.0.1:$clientPort"
    $env:CREAMLY_TEST_CREDENTIALS = Join-Path $dev ".local/postgres-$devDbPort/credentials.json"
    $env:CREAMLY_TEST_DB_PORT = "$devDbPort"
    $env:CREAMLY_TEST_AUTH_PORT = "$authPort"
    $env:CREAMLY_TEST_EVIDENCE = $evidence

    $viteConfig = Join-Path $dev 'client/vite.integration.config.mjs'
    @"
import config from './vite.config.js';
const api = 'http://127.0.0.1:$devApiPort';
export default { ...config, server: { ...config.server, port: $clientPort, proxy: { '/api': api, '/media': api } } };
"@ | Set-Content -LiteralPath $viteConfig -Encoding utf8

    SetUp-Database 'D01-sql' $dev $devDbPort
    Push-Location $dev
    try {
        try { Write-Protocol 'I06-auth' { Invoke-Node @("--env-file=.local/postgres-$devDbPort/server.env", (Join-Path $PSScriptRoot 'auth.mjs')) } }
        catch { }
    } finally { Pop-Location }
    $env:PORT = "$devApiPort"
    $env:APP_ORIGIN = "http://127.0.0.1:$clientPort"
    Start-Node (Join-Path $dev 'server') @("--env-file=../.local/postgres-$devDbPort/server.env", 'src/index.js') 'dev-server'
    $quotedVite = '"' + $vite + '"'
    Start-Node (Join-Path $dev 'client') @($quotedVite, '--host', '127.0.0.1', '--strictPort', '--config', 'vite.integration.config.mjs') 'vite'

    Push-Location $dev
    try {
        foreach ($suite in @(
            @{ Id = 'I01-catalog'; Path = 'catalog.mjs' },
            @{ Id = 'I02-basket'; Path = 'basket.mjs' },
            @{ Id = 'I03-order'; Path = 'orders.mjs' },
            @{ Id = 'I04-admin'; Path = 'admin.mjs' }
        )) {
            try { Write-Protocol $suite.Id { Invoke-Node @((Join-Path $PSScriptRoot $suite.Path)) } }
            catch { }
        }
    } finally { Pop-Location }

    Write-Protocol 'S01-build' {
        Push-Location (Join-Path $clean 'client')
        try { Invoke-Node @($vite, 'build') }
        finally { Pop-Location }
    }
    SetUp-Database 'S02-production-setup' $clean $prodDbPort
    $env:PORT = "$prodPort"
    $env:APP_ORIGIN = "http://127.0.0.1:$prodPort"
    Start-Node (Join-Path $clean 'server') @("--env-file=../.local/postgres-$prodDbPort/server.env", 'src/index.js', '--serve') 'production-server'
    Push-Location $dev
    try {
        Write-Protocol 'I05-production' {
            Invoke-Node @((Join-Path $PSScriptRoot 'production.mjs'), "$prodPort", "$prodDbPort",
                          (Join-Path $clean ".local/postgres-$prodDbPort/credentials.json"), (Join-Path $evidence 'reports.png'))
        }
    }
    finally { Pop-Location }
    if ($failures.Count) { throw "Не пройдены: $($failures -join ', ')" }
} finally {
    foreach ($process in $processes) {
        if (-not $process.HasExited) { Stop-Process -InputObject $process }
    }
    foreach ($database in $databases) {
        if (Test-Path -LiteralPath (Join-Path (Split-Path -Parent (Split-Path -Parent $database.Script)) ".local/postgres-$($database.Port)/setup.done")) {
            & $database.Script -Action Stop -Port $database.Port -PgBin $PgBin
        }
    }
    $env:PORT = $oldPort
    $env:APP_ORIGIN = $oldOrigin
    foreach ($name in $previousTestEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousTestEnvironment[$name], 'Process')
    }
}

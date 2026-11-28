#requires -Version 7.0
param(
    [ValidateSet('Setup', 'Verify', 'Start', 'Stop')]
    [string]$Action = 'Setup',
    [string]$PgBin = 'C:\Program Files\PostgreSQL\18\bin',
    [ValidateRange(1024, 65535)]
    [int]$Port = 55432
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$localPath = Join-Path (Split-Path -Parent $PSScriptRoot) ".local/postgres-$Port"
$dataPath = Join-Path $localPath 'data'
$credentialsPath = Join-Path $localPath 'credentials.json'
$readyPath = Join-Path $localPath 'setup.done'
$psql = Join-Path $PgBin 'psql.exe'
$pgCtl = Join-Path $PgBin 'pg_ctl.exe'
$initdb = Join-Path $PgBin 'initdb.exe'
$owner = 'creamly_owner'
$roleNames = @('catalog', 'auth', 'buyer', 'admin', 'session', 'report')

foreach ($program in @($psql, $pgCtl, $initdb)) {
    if (-not (Test-Path -LiteralPath $program -PathType Leaf)) {
        throw "Укажите каталог bin PostgreSQL через -PgBin. Файл не найден: $program"
    }
}

function New-Password {
    [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLowerInvariant()
}

function Invoke-Psql {
    param([string]$Database, [string]$User, [string[]]$Arguments)

    $previousPassword = $env:PGPASSWORD
    $previousEncoding = $env:PGCLIENTENCODING
    try {
        $env:PGPASSWORD = $credentials[$User]
        $env:PGCLIENTENCODING = 'UTF8'
        & $psql -X -w -v ON_ERROR_STOP=1 -h 127.0.0.1 -p $Port -d $Database -U $User @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Ошибка psql для $User (код $LASTEXITCODE)."
        }
    } finally {
        $env:PGPASSWORD = $previousPassword
        $env:PGCLIENTENCODING = $previousEncoding
    }
}

function Start-Database {
    & $pgCtl status -D $dataPath *> $null
    if ($LASTEXITCODE -ne 0) {
        $logPath = Join-Path $localPath 'postgres.log'
        & $pgCtl start -D $dataPath -l $logPath -o "-h 127.0.0.1 -p $Port" -w -t 25
        if ($LASTEXITCODE -ne 0) {
            throw "Не удалось запустить PostgreSQL на порту $Port. Журнал: $logPath"
        }
    }
}

function Confirm-LocalDatabase {
    $actual = Invoke-Psql -Database postgres -User $owner -Arguments @('-Atq', '-c', 'SHOW data_directory')
    if ([IO.Path]::GetFullPath($actual) -ne [IO.Path]::GetFullPath($dataPath)) {
        throw "На порту $Port отвечает другой экземпляр PostgreSQL."
    }
}

function Initialize-Database {
    if (Test-Path -LiteralPath $localPath) {
        throw "В каталоге $localPath осталась незавершённая настройка. Выберите свободный порт через -Port."
    }
    New-Item -Path $localPath -ItemType Directory -Force | Out-Null
    foreach ($user in @($owner, 'demo_buyer', 'demo_admin') + ($roleNames | ForEach-Object { "creamly_api_$_" })) {
        $credentials[$user] = New-Password
    }
    $credentials | ConvertTo-Json | Set-Content -LiteralPath $credentialsPath -Encoding utf8

    $passwordFile = Join-Path $localPath 'initdb-password'
    try {
        [IO.File]::WriteAllText($passwordFile, $credentials[$owner] + [Environment]::NewLine)
        & $initdb -D $dataPath -U $owner "--pwfile=$passwordFile" --auth=scram-sha-256 --encoding=UTF8 --locale=C --locale-provider=icu --icu-locale=ru-RU
        if ($LASTEXITCODE -ne 0) {
            throw "Ошибка initdb (код $LASTEXITCODE)."
        }
    } finally {
        if (Test-Path -LiteralPath $passwordFile) {
            Remove-Item -LiteralPath $passwordFile
        }
    }
    Start-Database
    Confirm-LocalDatabase
    Invoke-Psql -Database postgres -User $owner -Arguments @('-c', 'CREATE DATABASE creamly')

    $variables = @{
        CREAMLY_DEMO_BUYER_PASSWORD = $credentials['demo_buyer']
        CREAMLY_DEMO_ADMIN_PASSWORD = $credentials['demo_admin']
    }
    foreach ($role in $roleNames) {
        $variables["CREAMLY_PG_$($role.ToUpperInvariant())_PASSWORD"] = $credentials["creamly_api_$role"]
    }
    $previousVariables = @{}
    try {
        foreach ($name in $variables.Keys) {
            $previousVariables[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
            [Environment]::SetEnvironmentVariable($name, $variables[$name], 'Process')
        }
        foreach ($file in @('01_schema.sql', '02_seed.sql', '07_api_roles.sql')) {
            Write-Host "Выполняется $file"
            Invoke-Psql -Database creamly -User $owner -Arguments @('-f', (Join-Path $PSScriptRoot $file))
        }
    } finally {
        foreach ($name in $previousVariables.Keys) {
            [Environment]::SetEnvironmentVariable($name, $previousVariables[$name], 'Process')
        }
    }

    New-Item -Path $readyPath -ItemType File | Out-Null
}

function Update-ServerEnvironment {
    if (-not $credentials['session_secret']) {
        $credentials['session_secret'] = (New-Password) + (New-Password)
        $credentials | ConvertTo-Json | Set-Content -LiteralPath $credentialsPath -Encoding utf8
    }

    $connectionSettings = foreach ($role in $roleNames) {
        $user = "creamly_api_$role"
        $password = $credentials[$user]
        "DATABASE_$($role.ToUpperInvariant())_URL=postgresql://$($user):$password@127.0.0.1:$Port/creamly"
    }
    ($connectionSettings + "SESSION_SECRET=$($credentials['session_secret'])") |
        Set-Content -LiteralPath (Join-Path $localPath 'server.env') -Encoding utf8
}

function Test-Login {
    param([string]$Role, [string]$Query)

    $result = Invoke-Psql -Database creamly -User "creamly_api_$Role" -Arguments @('-Atq', '-c', $Query)
    if ($result -cne 't') {
        throw "Проверка прав creamly_api_$Role не прошла."
    }
    Write-Output "PASS creamly_api_$Role"
}

function Test-Database {
    $sqlLog = Join-Path $localPath 'verification.log'
    Set-Content -LiteralPath $sqlLog -Value 'Creamly — проверка базы данных' -Encoding utf8
    foreach ($file in @('03_queries.sql', '04_tests.sql', '05_transactions.sql')) {
        Write-Output "Проверяется $file"
        Add-Content -LiteralPath $sqlLog -Value @('', $file) -Encoding utf8
        Invoke-Psql -Database creamly -User $owner -Arguments @('-f', (Join-Path $PSScriptRoot $file)) |
            Tee-Object -FilePath $sqlLog -Append
    }
    & {
        Test-Login catalog @'
SELECT count(*) = 6 AND NOT has_table_privilege('creamly.orders', 'SELECT')
  AND lower(U&'\0412\0410\041D\0418\041B\042C') = U&'\0432\0430\043D\0438\043B\044C'
  AND count(*) FILTER (WHERE name ILIKE U&'%\041D\0418\041B\042C%') = 3
FROM creamly.v_catalog
'@
        Test-Login auth @'
SELECT count(*) = 3
  AND has_function_privilege('creamly.register_buyer(text,text,text)', 'EXECUTE')
  AND NOT has_table_privilege('creamly.users', 'INSERT')
FROM creamly.users
WHERE email IN ('buyer.a@example.test', 'buyer.b@example.test', 'admin@example.test')
'@
        Test-Login buyer @'
BEGIN;
SET LOCAL creamly.user_id = '1';
SELECT count(DISTINCT order_id) = 1 AND bool_and(user_id = 1)
  AND NOT has_table_privilege('creamly.orders', 'SELECT')
FROM creamly.buyer_orders();
ROLLBACK;
'@
        Test-Login admin @'
SELECT count(DISTINCT order_id) = 2 AND has_column_privilege('creamly.orders', 'status', 'UPDATE')
  AND NOT has_column_privilege('creamly.orders', 'total_amount', 'UPDATE')
  AND NOT has_table_privilege('creamly.users', 'SELECT')
FROM creamly.v_order_details
'@
        Test-Login session @'
BEGIN;
INSERT INTO creamly.sessions VALUES ('creamly-login-check', '{}', (now() AT TIME ZONE 'UTC') + interval '1 minute');
SELECT current_setting('TimeZone') = 'UTC'
  AND EXISTS (SELECT FROM creamly.sessions WHERE sid = 'creamly-login-check')
  AND NOT has_table_privilege('creamly.users', 'SELECT');
ROLLBACK;
'@
        Test-Login report @'
SELECT coalesce(sum(orders_count), 0) = 2
  AND NOT has_table_privilege('creamly.orders', 'SELECT')
  AND NOT has_table_privilege('creamly.users', 'SELECT')
FROM creamly.v_daily_orders
'@
    } | Tee-Object -FilePath $sqlLog -Append

    $reportDirectory = Join-Path $localPath 'reports'
    $previousPassword = $env:PGPASSWORD
    $previousEncoding = $env:PGCLIENTENCODING
    try {
        $env:PGPASSWORD = $credentials['creamly_api_report']
        & (Join-Path $PSScriptRoot '06_daily_report.ps1') -PsqlPath $psql -DbHost '127.0.0.1' -Port $Port -OutputDir $reportDirectory
    } finally {
        $env:PGPASSWORD = $previousPassword
        $env:PGCLIENTENCODING = $previousEncoding
    }
    $moscow = [TimeZoneInfo]::FindSystemTimeZoneById('Russian Standard Time')
    $day = [TimeZoneInfo]::ConvertTimeFromUtc([datetime]::UtcNow, $moscow).Date.AddDays(-1).ToString('yyyy-MM-dd')
    $reportPath = Join-Path $reportDirectory "orders_$day.csv"
    $report = @(Import-Csv -LiteralPath $reportPath)
    if ($report.Count -ne 1 -or $report[0].report_date -ne $day) {
        throw 'CSV за предыдущий день сформирован неверно.'
    }
    Write-Output "PASS CSV: $reportPath" | Tee-Object -FilePath $sqlLog -Append
    Write-Host "Вывод SQL-проверок: $sqlLog"
}

if ($Action -eq 'Setup' -and -not (Test-Path -LiteralPath $readyPath)) {
    $credentials = @{}
    Initialize-Database
} else {
    if (-not (Test-Path -LiteralPath $readyPath)) {
        throw "Подготовьте базу через -Action Setup для порта $Port."
    }
    $credentials = Get-Content -Raw -LiteralPath $credentialsPath | ConvertFrom-Json -AsHashtable
    if ($Action -eq 'Stop') {
        & $pgCtl status -D $dataPath *> $null
        if ($LASTEXITCODE -eq 0) {
            & $pgCtl stop -D $dataPath -m fast -w
            if ($LASTEXITCODE -ne 0) {
                throw "Ошибка остановки PostgreSQL (код $LASTEXITCODE)."
            }
        }
        return
    }
    Start-Database
    Confirm-LocalDatabase
}

Update-ServerEnvironment
if ($Action -in @('Setup', 'Verify')) {
    Test-Database
}
Write-Host "База creamly доступна по адресу 127.0.0.1:$Port."

param([string]$PsqlPath='psql',[string]$Database='creamly',[string]$DbHost='localhost',[int]$Port=5432,[string]$User='creamly_api_report',[string]$OutputDir=(Join-Path $PSScriptRoot 'daily_reports'))
$ErrorActionPreference='Stop'
$env:PGCLIENTENCODING='UTF8'
[void](New-Item -ItemType Directory -Force -Path $OutputDir)
$tz=[TimeZoneInfo]::FindSystemTimeZoneById('Russian Standard Time')
$day=[TimeZoneInfo]::ConvertTimeFromUtc([datetime]::UtcNow,$tz).Date.AddDays(-1).ToString('yyyy-MM-dd')
$out=Join-Path $OutputDir "orders_$day.csv"
$tmp="$out.tmp"
$query="SELECT d.report_date,coalesce(v.orders_count,0) AS orders_count,coalesce(v.cancelled_count,0) AS cancelled_count,coalesce(v.order_value,0) AS order_value,coalesce(v.completed_value,0) AS completed_value FROM (SELECT DATE '$day' AS report_date) d LEFT JOIN creamly.v_daily_orders v USING(report_date);"
try {
 & $PsqlPath -X -q --no-password "--host=$DbHost" "--port=$Port" "--username=$User" "--dbname=$Database" '--set=ON_ERROR_STOP=1' --csv "--output=$tmp" '--command' $query
 if($LASTEXITCODE -ne 0){throw "psql failed: $LASTEXITCODE"}
 Move-Item -Force -Path $tmp -Destination $out
} finally {if(Test-Path $tmp){Remove-Item -Force $tmp}}

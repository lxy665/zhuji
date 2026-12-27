[CmdletBinding()]
param([Parameter(Mandatory)][string]$Backup)
$ErrorActionPreference = 'Stop'
$source = (Get-Item -LiteralPath $Backup).FullName
$recordedHash = (Get-Content -LiteralPath "$source.sha256" -Raw).Trim()
if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $recordedHash) { throw '备份校验值不一致。' }
$name = 'fitplan-restore-' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$previous = $env:MYSQL_ROOT_PASSWORD
$previousDb = $env:DB_PASSWORD
$previousJwt = $env:AUTH_JWT_SECRET
$watch = [Diagnostics.Stopwatch]::StartNew()
$started = $false
$docker = @('--context','desktop-linux')
try {
    $env:MYSQL_ROOT_PASSWORD = [guid]::NewGuid().ToString('N')
    docker @docker run -d --rm --network none --name $name --env MYSQL_ROOT_PASSWORD --env MYSQL_DATABASE=fitplan_restore mysql:8.4 | Out-Null
    if ($LASTEXITCODE) { throw '无法启动恢复容器。' }
    $started = $true
    $ready = $false
    for ($attempt = 0; $attempt -lt 45; $attempt++) {
        docker @docker exec $name sh -ec 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -h127.0.0.1 -uroot -N -e "SELECT 1" fitplan_restore' *> $null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) { throw '恢复容器启动超时。' }
    docker @docker cp $source ($name + ':/tmp/fitplan.sql')
    if ($LASTEXITCODE) { throw '备份文件无法送入恢复容器。' }
    docker @docker exec $name sh -ec 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot fitplan_restore < /tmp/fitplan.sql'
    if ($LASTEXITCODE) { throw '导入恢复失败。' }
    $queries = @("SELECT 'migration', version_num FROM alembic_version;",
        "SELECT 'users', COUNT(*) FROM users;", "SELECT 'plans', COUNT(*) FROM plan_events;",
        "SELECT 'challenges', COUNT(*) FROM challenges;", "SELECT 'challenge_members', COUNT(*) FROM challenge_members;",
        "SELECT 'operation_events', COUNT(*) FROM operation_events;",
        "SELECT 'orphan_challenge_events', COUNT(*) FROM challenge_events e LEFT JOIN plan_events p ON e.plan_event_id=p.id WHERE p.id IS NULL;")
    ($queries -join [Environment]::NewLine) | docker @docker exec -i $name sh -ec 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N -B fitplan_restore'
    if ($LASTEXITCODE) { throw '导入后的数据核对失败。' }
    $env:DB_PASSWORD = $env:MYSQL_ROOT_PASSWORD
    $env:AUTH_JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
    Get-Content -LiteralPath (Join-Path $PSScriptRoot 'verify_restore.py') -Raw |
        docker @docker run --rm -i --network ("container:" + $name) --env DB_HOST=127.0.0.1 --env DB_NAME=fitplan_restore --env DB_USER=root --env DB_PASSWORD --env AUTH_JWT_SECRET --env APP_ENV=test fitplan-server-api:local python -
    if ($LASTEXITCODE) { throw '恢复后的应用联调失败。' }
    [pscustomobject]@{ RestoreElapsedSeconds = [Math]::Round($watch.Elapsed.TotalSeconds, 1); VerifiedSHA256 = $recordedHash }
} finally {
    if ($started) { docker @docker stop $name | Out-Null }
    $env:MYSQL_ROOT_PASSWORD = $previous
    $env:DB_PASSWORD = $previousDb
    $env:AUTH_JWT_SECRET = $previousJwt
}

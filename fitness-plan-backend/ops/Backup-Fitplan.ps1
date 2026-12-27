[CmdletBinding()]
param([string]$Destination = 'E:\FitPlanBackups', [ValidateRange(1,90)][int]$Keep = 7)
$ErrorActionPreference = 'Stop'
$folder = [IO.Path]::GetFullPath($Destination)
if ([IO.Path]::GetPathRoot($folder) -eq $folder) { throw '请指定单独的备份文件夹。' }
$null = New-Item -ItemType Directory -Path $folder -Force
$file = Join-Path $folder ('fitplan-' + (Get-Date -Format yyyyMMdd-HHmmss-fff) + '.sql')
$partial = "$file.partial"
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = (Get-Command docker.exe -ErrorAction Stop).Source
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
foreach ($arg in @('--context', 'desktop-linux', 'exec', 'fitplan-server-mysql-1', 'sh', '-ec',
    'MYSQL_PWD="$MYSQL_PASSWORD" exec mysqldump --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --user="$MYSQL_USER" "$MYSQL_DATABASE"')) {
    $start.ArgumentList.Add($arg)
}
$process = [Diagnostics.Process]::new()
$process.StartInfo = $start
$started = $false
try {
    $started = $process.Start()
    if (-not $started) { throw '无法启动备份进程。' }
    $errors = $process.StandardError.ReadToEndAsync()
    $stream = [IO.File]::Open($partial, 'CreateNew', 'Write', 'None')
    try { $process.StandardOutput.BaseStream.CopyTo($stream) } finally { $stream.Dispose() }
    $process.WaitForExit()
    $null = $errors.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0 -or (Get-Item -LiteralPath $partial).Length -eq 0) {
        throw '备份未完成，请检查 Docker 和 MySQL 状态。'
    }
    $hash = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash
    Move-Item -LiteralPath $partial -Destination $file
    Set-Content -LiteralPath "$file.sha256" -Value $hash -Encoding ascii
    Get-ChildItem -LiteralPath $folder -File -Filter 'fitplan-*.sql' |
        Where-Object { $_.Name -match '^fitplan-\d{8}-\d{6}-\d{3}\.sql$' } |
        Sort-Object Name -Descending | Select-Object -Skip $Keep | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName
            if (Test-Path -LiteralPath ($_.FullName + '.sha256')) { Remove-Item -LiteralPath ($_.FullName + '.sha256') }
        }
    [pscustomobject]@{ Backup = $file; Bytes = (Get-Item -LiteralPath $file).Length; SHA256 = $hash }
} finally {
    if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial }
    if ($started -and -not $process.HasExited) { $process.Kill() }
    $process.Dispose()
}

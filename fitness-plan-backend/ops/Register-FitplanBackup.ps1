[CmdletBinding()]
param([string]$Destination = 'E:\FitPlanBackups')
$ErrorActionPreference = 'Stop'
$name = 'FitPlan-Database-Backup'
$script = Join-Path $PSScriptRoot 'Backup-Fitplan.ps1'
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$pwsh = (Get-Command pwsh.exe -ErrorAction Stop).Source
if ($Destination.Contains('"') -or $script.Contains('"')) { throw '路径不能包含英文双引号。' }
$arguments = '-NoLogo -NoProfile -WindowStyle Hidden -NonInteractive -File "{0}" -Destination "{1}" -Keep 7' -f $script, $Destination
$action = New-ScheduledTaskAction -Execute $pwsh -Argument $arguments
$trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(3))
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15) -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Description '铸己 Docker MySQL 每日备份' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Get-ScheduledTaskInfo -TaskName $name | Select-Object TaskName, LastRunTime, NextRunTime, LastTaskResult

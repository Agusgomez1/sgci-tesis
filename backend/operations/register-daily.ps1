param(
  [Parameter(Mandatory)][string]$Directory,
  [ValidateSet('S4U','Interactive')][string]$LogonType='S4U'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Directory).Path
$name = 'SGCI-Defensa-P4'
$node = (Resolve-Path -LiteralPath (Join-Path $root 'node.exe')).Path
$script = (Resolve-Path -LiteralPath (Join-Path $root 'runner/backend/operations/daily-local.mjs')).Path
$config = (Resolve-Path -LiteralPath (Join-Path $root 'backup.env')).Path
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Ya existe una tarea con ese nombre.' }
$action = New-ScheduledTaskAction -Execute $node -Argument ('--env-file="{0}" "{1}" run "{2}"' -f $config,$script,$root) -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At '03:00'
$utc = [datetime]::UtcNow
$next = $utc.Date.AddHours(3)
if ($next -le $utc) { $next = $next.AddDays(1) }
$trigger.StartBoundary = $next.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType $LogonType -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'SGCI: copia diaria de la instalación sintética P4 y control de integridad.' | Out-Null

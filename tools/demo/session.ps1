param(
  [Parameter(Mandatory)][ValidateSet('Start','Stop','Status','NewRun')][string]$Action,
  [string]$Directory='.local/presentation',
  [ValidateSet('chrome','msedge')][string]$Browser='chrome',
  [switch]$NoBrowser
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$node=(Get-Command node.exe -ErrorAction Stop).Source
$root=[IO.Path]::GetFullPath((Join-Path $repo $Directory))
$lock=$null
$previous=@{}
$previousLocation=Get-Location
function Same-Path([string]$Left,[string]$Right) { return [IO.Path]::GetFullPath($Left).Equals([IO.Path]::GetFullPath($Right),[StringComparison]::OrdinalIgnoreCase) }
function Read-Settings {
  $readAction=if($Action -in @('Stop','Status')){'manifest'}else{'settings'}
  $result=& $node tools/demo/presentation.mjs $readAction $root
  if ($LASTEXITCODE -ne 0) { throw 'Configuracion de instalacion no valida.' }
  return ($result | ConvertFrom-Json)
}
function Own-Api {
  $listeners=@(Get-NetTCPConnection -State Listen -LocalPort $settings.apiPort -ErrorAction SilentlyContinue)
  if (!(Test-Path -LiteralPath $apiState)) { if($listeners.Count){throw 'Puerto API ocupado sin estado propio.'};return $null }
  $state=Get-Content -LiteralPath $apiState -Raw | ConvertFrom-Json
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$state.pid)
  if (!$process) { if($listeners.Count){throw 'Puerto API ocupado por otro proceso.'};return $null }
  if (!(Same-Path $process.ExecutablePath $node) -or $process.CreationDate.ToUniversalTime().Ticks -ne ([datetime]$state.started).ToUniversalTime().Ticks -or !$process.CommandLine.Contains('--env-file="'+$config+'"') -or !$process.CommandLine.Contains('backend/src/server.ts')) { throw 'Identidad API distinta; se conserva el proceso.' }
  foreach($listener in $listeners){if($listener.LocalAddress -ne '127.0.0.1' -or $listener.OwningProcess -ne $process.ProcessId){throw 'Listener API no coincide.'}}
  return $process
}
function Own-Postgres([switch]$Ready) {
  $listeners=@(Get-NetTCPConnection -State Listen -LocalPort $settings.databasePort -ErrorAction SilentlyContinue)
  if ($listeners.Count -gt 1 -or ($listeners.Count -eq 1 -and $listeners[0].LocalAddress -ne '127.0.0.1')) { throw 'Puerto PostgreSQL ocupado por una escucha inesperada.' }
  if (!(Test-Path -LiteralPath (Join-Path $data 'postmaster.pid'))) {
    $untracked=@(Get-CimInstance Win32_Process -Filter "Name='postgres.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($data) })
    if($Ready -and !$listeners.Count){return $false} # bounded startup may precede the PID file
    if($listeners.Count -or $untracked.Count){throw 'PostgreSQL sin identidad completa; no se declara detenido.'}
    return $false
  }
  $postmaster=Get-Content -LiteralPath (Join-Path $data 'postmaster.pid')
  if($postmaster.Count -lt 3){if($Ready -and !$listeners.Count){return $false};throw 'Identidad PostgreSQL incompleta.'}
  $pgPid=[int]$postmaster[0]
  if($listeners.Count -and $listeners[0].OwningProcess -ne $pgPid){throw 'Puerto PostgreSQL ajeno.'}
  $process=Get-CimInstance Win32_Process -Filter ('ProcessId='+$pgPid)
  if(!$process){if($listeners.Count){throw 'Listener sin proceso PostgreSQL propio.'};return $false}
  $option=[regex]::Match([string]$process.CommandLine,'(?i)(?:^|\s)-D\s+(?:"(?<quoted>[^"]+)"|(?<bare>\S+))')
  $path=$option.Groups['quoted'].Value;if(!$path){$path=$option.Groups['bare'].Value}
  $started=[DateTimeOffset]::FromUnixTimeSeconds([long]$postmaster[2]).UtcDateTime
  if(!$process -or !(Same-Path $process.ExecutablePath (Join-Path $settings.postgresBin 'postgres.exe')) -or !$option.Success -or !(Same-Path $path $data) -or !(Same-Path $postmaster[1] $data) -or [Math]::Abs(($process.CreationDate.ToUniversalTime()-$started).TotalSeconds) -gt 10){throw 'Identidad PostgreSQL no coincide; no se detiene.'}
  if($Ready){return $listeners.Count -eq 1};return $true
}
function Stop-Api {
  $process=Own-Api
  if($process){Stop-Process -Id $process.ProcessId -ErrorAction Stop;Wait-Process -Id $process.ProcessId -ErrorAction SilentlyContinue}
  if(Get-NetTCPConnection -State Listen -LocalPort $settings.apiPort -ErrorAction SilentlyContinue){throw 'La API no quedo detenida.'}
}
try {
  Set-Location -LiteralPath $repo
  # Never inherit another installation's connection, proxy or TLS settings.
  Get-ChildItem Env: | Where-Object Name -Match '^(PG|AUTH_|HTTPS_|WEB_DIST_DIR$|PORT$|HOST$|NODE_ENV$|NODE_OPTIONS$|NODE_TLS_REJECT_UNAUTHORIZED$|NODE_EXTRA_CA_CERTS$|SGCI_DEMO_ORIGIN$)' | ForEach-Object {
    $previous[$_.Name]=$_.Value;Remove-Item -LiteralPath ('Env:'+$_.Name)
  }
  $settings=Read-Settings
  if (!(Same-Path $node $settings.nodeExecutable)) { throw 'Node difiere de la instalacion preparada; revisar antes de continuar.' }
  $lockPath=Join-Path $root 'operation.lock'
  $lock=[IO.File]::Open($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::Read)
  $lockToken=[Guid]::NewGuid().ToString('N')
  $bytes=[Text.UTF8Encoding]::new($false).GetBytes((@{pid=$PID;token=$lockToken}|ConvertTo-Json -Compress))
  $lock.Write($bytes,0,$bytes.Length);$lock.Flush()
  $settings=Read-Settings
  $data=Join-Path $root 'pgdata';$config=Join-Path $root 'config/backend.env';$apiState=Join-Path $root 'api-state.json'
  $profile=Join-Path $root $Browser
  $env:NODE_EXTRA_CA_CERTS=Join-Path $root 'pki/ca.crt'
  if($Action -eq 'Status'){
    $api=Own-Api;$pg=Own-Postgres
    [pscustomobject]@{ApiProcess=[bool]$api;ApiListening=[bool](Get-NetTCPConnection -State Listen -LocalPort $settings.apiPort -ErrorAction SilentlyContinue);DatabaseProcess=$pg;DatabaseListening=[bool](Own-Postgres -Ready);Url="https://localhost:$($settings.apiPort)"} | Format-List | Out-Host
  } elseif($Action -eq 'Stop') {
    Stop-Api
    if(Own-Postgres){& (Join-Path $settings.postgresBin 'pg_ctl.exe') -D $data stop -m fast -w;if($LASTEXITCODE -ne 0){throw 'PostgreSQL no confirmo cierre.'}}
    if(Own-Postgres){throw 'El proceso PostgreSQL propio no quedo detenido.'}
    if(Get-NetTCPConnection -State Listen -LocalPort $settings.apiPort,$settings.databasePort -ErrorAction SilentlyContinue){throw 'Queda un listener; no se declara cierre completo.'}
    Write-Host 'API y base propias detenidas. Datos y perfiles conservados; cerrar sus ventanas y el AVD propio si se uso Android.'
  } else {
    if($Action -eq 'NewRun') {
      $openProfiles=@(Get-CimInstance Win32_Process | Where-Object {$_.Name -in @('chrome.exe','msedge.exe') -and ($_.CommandLine.Contains((Join-Path $root 'chrome')) -or $_.CommandLine.Contains((Join-Path $root 'msedge')))})
      if($openProfiles.Count){throw 'Cerrar los navegadores propios antes de preparar otro ensayo; cerrar tambien la sesion Android.'}
    }
    if(!(Own-Postgres)){
      Start-Process -FilePath (Join-Path $settings.postgresBin 'pg_ctl.exe') -ArgumentList @('-D',('"'+$data+'"'),'-l',('"'+(Join-Path $root 'postgres.log')+'"'),'start') -WindowStyle Hidden
    }
    for($attempt=0;$attempt -lt 30;$attempt++){if(Own-Postgres -Ready){break};Start-Sleep -Seconds 1}
    if(!(Own-Postgres -Ready)){throw 'PostgreSQL propio no quedo listo.'}
    if($Action -eq 'NewRun'){
      Stop-Api
      & $node tools/demo/presentation.mjs new-run-locked $root $lockToken
      if($LASTEXITCODE -ne 0){throw 'Nuevo ensayo no confirmado; conservar bases y archivos parciales.'}
      $settings=Read-Settings
    }
    if($settings.database -eq 'sgci_demo'){throw 'La semilla no se usa para ventas. Ejecutar seed y luego NewRun.'}
    $api=Own-Api
    if(!$api){
      $stamp=Get-Date -Format yyyyMMdd-HHmmss-fff
      $inputFile=Join-Path $root 'api-input.txt'
      if(!(Test-Path -LiteralPath $inputFile)){[IO.File]::WriteAllText($inputFile,'')}
      if((Get-Item -LiteralPath $inputFile).Length -ne 0){throw 'Entrada API inesperada.'}
      $process=Start-Process -FilePath $node -ArgumentList @(('--env-file="'+$config+'"'),'backend/src/server.ts') -WorkingDirectory $repo -WindowStyle Hidden -RedirectStandardInput $inputFile -RedirectStandardOutput (Join-Path $root "api-$stamp.stdout.log") -RedirectStandardError (Join-Path $root "api-$stamp.stderr.log") -PassThru
      $identity=Get-CimInstance Win32_Process -Filter ('ProcessId='+$process.Id)
      [IO.File]::WriteAllText($apiState,(@{pid=$process.Id;started=$identity.CreationDate.ToUniversalTime().ToString('o')}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
    }
    & $node --input-type=module -e "const origin=process.argv[1];let ok=false;for(let i=0;i<30;i++){try{for(const path of ['/','/api/health']){const r=await fetch(origin+path,{signal:AbortSignal.timeout(2000)});if(r.status!==200)throw 0;}ok=true;break;}catch{await new Promise(r=>setTimeout(r,500));}}if(!ok)process.exitCode=1;" "https://localhost:$($settings.apiPort)"
    if($LASTEXITCODE -ne 0){throw 'API/Web no superaron HTTPS. Revisar logs privados; no aceptar excepciones TLS.'}
    [void](Own-Api)
    if(!$NoBrowser){
      $env:SGCI_DEMO_ORIGIN="https://localhost:$($settings.apiPort)"
      if(!(Test-Path -LiteralPath $profile)){
        & $node tools/demo/browser-profile.mjs $Browser $profile (Join-Path $root 'pki/ca.crt')
        if($LASTEXITCODE -ne 0){throw 'Perfil no confirmado; conservarlo para diagnostico.'}
      }
      $marker=Get-Content -LiteralPath (Join-Path $profile 'sgci-demo-profile.json') -Raw | ConvertFrom-Json
      if($marker.channel -ne $Browser -or $marker.origin -ne $env:SGCI_DEMO_ORIGIN){throw 'Perfil no corresponde a esta instalacion.'}
      $relativeBrowser=if($Browser -eq 'chrome'){'Google/Chrome/Application/chrome.exe'}else{'Microsoft/Edge/Application/msedge.exe'}
      $executable=@($env:ProgramFiles,${env:ProgramFiles(x86)},$env:LOCALAPPDATA) | Where-Object {$_} | ForEach-Object {Join-Path $_ $relativeBrowser} | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1
      if(!$executable){throw 'Instalar el navegador elegido.'}
      Start-Process -FilePath $executable -ArgumentList @(('--user-data-dir="'+$profile+'"'),'--no-first-run',$env:SGCI_DEMO_ORIGIN) -WindowStyle Normal
    }
    Write-Host "Demostracion lista en https://localhost:$($settings.apiPort)/. Usuarios y claves propios en config/*.env; no publicarlos."
  }
} catch {Write-Host ('Demostracion no confirmada: '+$_.Exception.Message) -ForegroundColor Red;exit 1}
finally {
  if($lock){$lock.Dispose();Remove-Item -LiteralPath $lockPath -ErrorAction Stop}
  Remove-Item Env:NODE_EXTRA_CA_CERTS -ErrorAction SilentlyContinue
  Remove-Item Env:SGCI_DEMO_ORIGIN -ErrorAction SilentlyContinue
  foreach($name in $previous.Keys){[Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')}
  Set-Location $previousLocation
}

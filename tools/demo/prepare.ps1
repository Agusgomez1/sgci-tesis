param(
  [string]$Directory = '.local/demo',
  [string]$PostgresBin = $env:SGCI_POSTGRES_BIN,
  [int]$DatabasePort = 55446
)
$ErrorActionPreference = 'Stop'
if (-not $PostgresBin -or $DatabasePort -lt 1024 -or $DatabasePort -gt 65535) { throw 'Indicar PostgreSQL y un puerto local no privilegiado.' }
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$root = [IO.Path]::GetFullPath((Join-Path $repo $Directory))
if (-not $root.StartsWith((Join-Path $repo '.local/'), [StringComparison]::OrdinalIgnoreCase) -or (Test-Path -LiteralPath $root)) {
  throw 'Se requiere un directorio nuevo dentro de .local del repositorio.'
}
if (Get-NetTCPConnection -State Listen -LocalPort $DatabasePort -ErrorAction SilentlyContinue) { throw 'Puerto PostgreSQL ocupado.' }
New-Item -ItemType Directory -Path $root | Out-Null
$account = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls $root /inheritance:r /grant:r "${account}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'No se pudieron restringir los permisos.' }
Push-Location $repo
try {
  & node tools/demo/certificates.mjs (Join-Path $root 'pki')
  if ($LASTEXITCODE -ne 0) { throw 'Falló la preparación de certificados.' }
  $passwordFile = Join-Path $root 'bootstrap-password.txt'
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $password = ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
  [IO.File]::WriteAllText($passwordFile, $password, [Text.UTF8Encoding]::new($false))
  $data = Join-Path $root 'pgdata'
  & (Join-Path $PostgresBin 'initdb.exe') -D $data -U sgci_demo_bootstrap "--pwfile=$passwordFile" --auth=scram-sha-256 -E UTF8 --locale=C
  if ($LASTEXITCODE -ne 0) { throw 'Falló initdb; no se reemplazaron bases existentes.' }
  $pki = (Join-Path $root 'pki').Replace('\', '/').Replace("'", "''")
  [IO.File]::AppendAllText((Join-Path $data 'postgresql.conf'), "`nlisten_addresses='127.0.0.1'`nport=$DatabasePort`nssl=on`nssl_min_protocol_version='TLSv1.2'`nssl_cert_file='$pki/database.crt'`nssl_key_file='$pki/database.key'`n")
  [IO.File]::WriteAllText((Join-Path $data 'pg_hba.conf'), "hostssl all all 127.0.0.1/32 scram-sha-256`nhostnossl all all 127.0.0.1/32 reject`n")
  # Do not wait on pg_ctl's descendant PostgreSQL server.
  Start-Process -FilePath (Join-Path $PostgresBin 'pg_ctl.exe') -ArgumentList @('-D', ('"' + $data + '"'), '-l', ('"' + (Join-Path $root 'postgres.log') + '"'), 'start') -WindowStyle Hidden
  $ready = $false
  for ($attempt=0; $attempt -lt 30; $attempt++) {
    & (Join-Path $PostgresBin 'pg_isready.exe') -h 127.0.0.1 -p $DatabasePort -U sgci_demo_bootstrap -d postgres *> $null
    if ($LASTEXITCODE -eq 0) { $ready=$true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { throw 'PostgreSQL no inició; revisar el registro privado.' }
  # Process-local environment only; never persist passwords in shell profiles.
  $names = @('NODE_EXTRA_CA_CERTS','NODE_ENV','PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGSSLMODE','SGCI_DEMO_ALLOW_PREPARE')
  $previous = @{}
  foreach ($name in $names) { $previous[$name]=[Environment]::GetEnvironmentVariable($name,'Process') }
  try {
    $env:NODE_EXTRA_CA_CERTS=Join-Path $root 'pki/ca.crt'
    $env:NODE_ENV='production'; $env:PGHOST='localhost'; $env:PGPORT="$DatabasePort"
    $env:PGDATABASE='postgres'; $env:PGUSER='sgci_demo_bootstrap'; $env:PGPASSWORD=$password
    $env:PGSSLMODE='verify-full'; $env:SGCI_DEMO_ALLOW_PREPARE='yes'
    & node tools/demo/provision.mjs (Join-Path $root 'config') (Join-Path $root 'pki')
    if ($LASTEXITCODE -ne 0) { throw 'Falló la preparación. Conservar recursos y registros para diagnóstico; no repetir sobre el mismo directorio.' }
  } finally { foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process') } }
} finally { Pop-Location }
Write-Output 'Entorno preparado. Compilar Web y Android y seguir los READMEs; no se inició un servicio público.'

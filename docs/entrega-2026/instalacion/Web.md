> **Acceso vigente:** [despliegue remoto del 28/11/2026](Remoto.md). La guía siguiente conserva la instalación local y los resultados históricos del corte del 27/11/2026.

# Instalación local de SGCI en Windows 11

Versión de producto 79c83e87a747a0d04eb9cbd057187341b4f7682f. Empezá en una carpeta física nueva y corta (por ejemplo C:\sgci) que contenga el código del corte. El repositorio académico reúne backend, Web y Mobile. La distribución del corte y el acceso docente están sujetos a aprobación.

Instalá Git para Windows con OpenSSL 3, Node 24.16.0, npm 11, PostgreSQL 18 con los binarios de línea de comandos y Chrome o Edge. Se necesita espacio para dependencias y una base nueva. No se requieren permisos administrativos para ejecutar el sistema. Usá puertos locales libres. La instalación por defecto usa 3443 para HTTPS y 55446 para PostgreSQL. Verificá `node --version`, `npm.cmd --version` y la ubicación de los binarios de PostgreSQL.

No hay un `npm install` en la raíz.

```powershell
npm.cmd --prefix backend ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Falló instalación backend' }
npm.cmd --prefix web ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Falló instalación Web' }
$env:VITE_API_BASE_URL = '/api'
npm.cmd --prefix web run build
if ($LASTEXITCODE -ne 0) { throw 'Falló build Web' }
Remove-Item Env:VITE_API_BASE_URL
$env:SGCI_OPENSSL_BIN = 'C:\Program Files\Git\usr\bin\openssl.exe'
& $env:SGCI_OPENSSL_BIN version
# Ajustar SOLO la ruta de binarios a la instalación propia.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/demo/prepare.ps1 -Directory .local/presentation -PostgresBin 'C:\Program Files\PostgreSQL\18\bin' -ApiPort 3443 -DatabasePort 55446
if ($LASTEXITCODE -ne 0) { throw 'Falló preparación: conservar archivos y registros' }
node tools/demo/presentation.mjs seed .local/presentation
if ($LASTEXITCODE -ne 0) { throw 'Falló semilla: no repetir ni borrar recursos' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/demo/session.ps1 NewRun
if ($LASTEXITCODE -ne 0) { throw 'Falló inicio: revisar registros privados' }
```

`ExecutionPolicy Bypass` se limita a ese proceso; no cambia la política del equipo. Si una política institucional lo impide, consultar al responsable, no cambiarla globalmente. Si los puertos están ocupados, el preparador se detiene y conserva el otro servicio: elegir dos libres en `prepare`, y usar ese puerto HTTPS también en Android. No abrir firewall ni túneles.

Se crean un clúster PostgreSQL independiente con TLS/SCRAM, roles separados, migraciones vigentes, una semilla `sgci_demo` y un ensayo nuevo. Solo los ensayos se sirven por la API; la semilla no se usa para ventas. Cada `NewRun` clona esa semilla después de comprobar su integridad. Conserva todas las bases anteriores y la configuración previa. No crea recursos externos ni depende de Mercado Pago/ARCA.

El navegador se abre en **https://localhost:3443/** con perfil propio. Abrirlo siempre con `session.ps1 Start`; el navegador habitual no confía en esta CA. Para Edge, agregar `-Browser msedge` a Start/NewRun. Si se informa error, no continuar con una pantalla/instalación anterior ni omitir TLS.

Los certificados duran **14 días** y la CA **30 días** desde su generación; alcanzan para una sesión dentro de su vigencia. Para otra fecha, comprobar vigencia antes de ensayar. Si vencieron, conservar la instalación anterior y preparar otra en directorio/puertos nuevos, con su perfil y APK propios. El controlador comprueba rutas fijas de esta instalación; no aplicar cambios manuales de PKI de otros procedimientos sobre ella.



## Volver al mismo ensayo

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/demo/session.ps1 Status
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/demo/session.ps1 Start
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/demo/session.ps1 Stop
```

Start continúa el ensayo y Stop detiene sus procesos. NewRun clona la semilla para comenzar otra práctica y conserva las anteriores. En `.local/presentation/config/` se generan los archivos privados administrator.env y cashier.env de esta instalación. Los nombres de prueba son admin.demo y caja.demo. Entregá las contraseñas personalmente por el canal autorizado. El [manual](../01-Manual.pdf) explica el recorrido con los datos ficticios.

## Evidencia del corte

Instalación desde lockfiles, compilación Web, creación y migración de una base descartable, inicio de sesión en Chrome, visualización de Ventas y catálogo, cierre de sesión y detención. Se usaron dos puertos libres alternativos sin cambiar los valores predeterminados del producto.

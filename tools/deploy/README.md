# Despliegue académico remoto

Versión de origen y desplegada: `21de53294899dee2dc5d3dc88c36d19389e798d1`, con adaptaciones de los PR 107 y 108. El corte funcional del 27/11/2026 se conserva. [Acceso vigente y APK](../../docs/entrega-2026/instalacion/Remoto.md) · [Validación remota](../../docs/entrega-2026/evidencia/despliegue-remoto-20261128.txt).

## Entorno vigente

Web y API: <https://sgci-academico.onrender.com> y `/api`. Render Free, Node 24.22.1, auto-deploy Off; Neon Free PostgreSQL 18.7. USD 0 de planes, sujeto a cuotas. No agregar dominios, proxies, tarjetas ni servicios pagos. Las credenciales se custodian fuera del repositorio y nunca se distribuyen con los clientes.

`render.yaml` declara build `bash tools/deploy/build-web.sh`, arranque `node backend/src/remote.ts` y health `/api/health`. La Web se compila con `VITE_API_BASE_URL=/api`. No se ejecutan migraciones en el arranque del servicio.

El perfil aprobado exige `AUTH_PROXY_MODE=render-free`, `AUTH_TRUSTED_PROXY=127.0.0.1` y `AUTH_WEB_ORIGIN=https://sgci-academico.onrender.com`, coincidente con `RENDER_EXTERNAL_URL`. Render aporta `RENDER` y `PORT`. Solo se acredita Free bajo el subdominio del proveedor. La validación de peer, Host y coherencia de encabezados falla de forma cerrada; no usar confianza global ni rangos arbitrarios. Cookies Secure/HttpOnly/SameSite=Strict y Origin exacto se conservan.

## Base y migraciones

`roles.sql` describe roles SQL separados para un proyecto académico nuevo. `sgci_migrator` es propietario; `sgci_app` es el único rol cargado en Render y no tiene privilegios administrativos ni membresías. En Neon, la creación de la base con propietario distinto puede exigir conceder temporalmente al administrador inicial `SET ROLE` sobre el migrador y retirarlo al terminar. Nunca ampliar los permisos de `sgci_app` para resolver esa restricción.

Configurar los campos `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` y `PGSSLMODE=verify-full` en archivos privados separados. Usar el endpoint directo y las raíces públicas confiables, sin CA de demo. Ejecutar `node --env-file=ARCHIVO_PRIVADO_MIGRADOR tools/deploy/migrate.ts`: 22 migraciones en la primera ejecución y 0 en la segunda. El bootstrap usa `backend/src/auth/bootstrap.ts` con variables privadas, nunca contraseñas versionadas.

**Salvedad comprobada de Neon:** `verify-database.ts` conserva la versión aprobada, que consulta `pg_stat_ssl`. Neon termina TLS en su proxy y ese indicador describe el tramo interno; no prueba el TLS cliente. En el despliegue se verificó el TLSSocket cliente con cifrado, certificado autorizado y hostname, además de `verifyMigrations` y `verifyRuntimeRole`. Hostname incorrecto y CA no confiable se rechazaron. No omitir la validación TLS ni interpretar ese indicador interno como autorización para usar `require` o `rejectUnauthorized:false`.

Para respaldo y restauración usar herramientas PostgreSQL 18.7 compatibles; el ensayo con 18.4 encontró `pg_attver` no reconocido y se resolvió con 18.7. Dumps, credenciales y registros operativos quedan fuera de esta entrega.

## Construcción del APK

El APK de entrega ya está compilado y firmado. Para una reconstrucción autorizada, usar Node 24, JDK 21, SDK/Build Tools 37 y NDK 27.1.12297006. En una copia física nueva, definir `EXPO_PUBLIC_API_URL=https://sgci-academico.onrender.com/api`, `EXPO_NO_DOTENV=1` y `NODE_ENV=production`; sin variables `SGCI_DEMO_*`.

```text
npm ci --prefix mobile
node tools/deploy/android-project.mjs RUTA_NUEVA
node mobile/node_modules/expo/bin/cli prebuild RUTA_NUEVA --platform android --no-install
```

Desde `RUTA_NUEVA/android`, ejecutar `gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a --no-daemon`. Alinear el APK sin firmar con `zipalign -P 16 -f 4`; firmar con `apksigner` y la clave académica privada, fuera del repositorio. Verificar firma, alineación y SHA-256 antes de distribuir. El paquete es `ar.edu.davinci.sgci.academico`, Android mínimo API 24. No publicar el APK sin firmar, la clave, configuración privada o la CA de la demo.

Distribución mediante [Release privada publicada](https://github.com/Agusgomez1/sgci-tesis/releases/tag/academico-remoto-20261128) sobre el PR docente #5 integrado. [Descargar APK ARM64](https://github.com/Agusgomez1/sgci-tesis/releases/download/academico-remoto-20261128/sgci-academico-arm64.apk); descarga autenticada y SHA-256 verificados. La instalación física ARM64 sigue pendiente; instrucciones y huella en la guía de acceso. No Google Play. QR/Point permanecen comercialmente bloqueados y ARCA pendiente.

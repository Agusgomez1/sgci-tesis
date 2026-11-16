# SGCI — Avance del Parcial 2

Proyecto de Francisco Gerardi y Agustín Gómez, Analista de Sistemas. Web operativa y Android de consulta sobre una API Node.js/Express y PostgreSQL. Esta entrega privada es una fotografía independiente del avance; no acredita el MVP completo ni aceptación docente.

Aplicación fuente: `d0e59eae7de20bf2837e3e930884c42e299df95d`. El código, pruebas, migraciones y herramientas se conservan sin cambios. Los documentos se adaptan para esta entrega. El historial de esta copia deriva del filtrado del desarrollo original: conserva autores y fechas, excluye documentación interna, adapta referencias históricas y modifica los SHA. No representa nuevos trabajos ni acredita nuevas pruebas. No se sincroniza automáticamente con desarrollo.

## Alcance y entregables

Sesiones por rol, Cajeros, productos y barras opcionales, stock por conteo, ventas en efectivo, resolución de pendientes, registro de devoluciones externas, gastos y resumen. Android consulta datos compartidos sin escritura comercial. MP/POS/ARCA, fiscalidad/anulación completas y aceptación integral siguen pendientes.

- [Backend e instalación HTTPS](backend/README.md).
- [Web](web/README.md).
- [Android](mobile/README.md).
- [Alcance funcional](docs/ALCANCE_FUNCIONAL.md).
- [Validación y limitaciones](docs/VALIDACION_ENTREGA.md).
- [Informe técnico PDF](docs/INFORME_ENTREGA.pdf).

## Instalación desde un checkout limpio

El recorrido de demostración es local y está preparado para Windows 11 con PowerShell, Chrome/Edge y un emulador Android exclusivo. Requiere acceso de lectura al repositorio privado y conexión a Internet para descargar dependencias y herramientas. No publica servicios en Internet ni requiere contratar infraestructura. Usar datos sintéticos y una carpeta física corta, nueva, sin espacios y **sin directorios que empiecen por punto en la ruta del checkout**; no copiar archivos privados de otra instalación. El servidor estático rechaza actualmente un checkout colocado, por ejemplo, dentro de `.local`; esa carpeta se usa solo para recursos privados dentro del checkout.

### 1. Herramientas y código

Instalar Git, Node.js 24.15.0 de la rama 24 con npm 11, PostgreSQL 18, OpenSSL 3, Chrome/Edge y Android Studio. Preparar JDK 21, SDK y AVD según [los requisitos Android](mobile/README.md#paquete-android-para-demostración-https). Python 3 es necesario para las comprobaciones automatizadas de Android y artefactos. PostgreSQL se utiliza mediante sus ejecutables: el preparador crea un clúster exclusivo y no usa el servicio ni las bases habituales del equipo.

En una terminal nueva, sin variables de otra instalación, clonar con la identidad GitHub propia. El destino `D:\sgci` es un ejemplo: elegir una carpeta nueva en una unidad física disponible. Para Android, limitar la raíz del checkout a 22 caracteres y usar la copia nativa `.local/a` y una caché Gradle corta según Mobile. No usar `subst`, unidades de red ni enlaces para abreviar el checkout: Gradle puede resolver parte de las rutas a su ubicación física y mezclar unidades. No mover una copia ya preparada ni borrar sus evidencias para reintentar; usar otro destino nuevo.

```powershell
git clone https://github.com/Agusgomez1/sgci-tesis-entrega.git D:\sgci
cd D:\sgci
git fetch origin
git switch --detach origin/main
git rev-parse HEAD
git status --short
node --version
npm --version
foreach ($component in 'backend', 'web', 'mobile') {
    npm --prefix $component ci
    if ($LASTEXITCODE -ne 0) { throw "Falló la instalación de $component" }
}
```

Registrar el SHA completo de la entrega.

### 2. Base, Web y API con HTTPS

Seguir en orden [Demostración local con HTTPS](backend/README.md#demostración-local-con-https): definir las rutas reales de PostgreSQL/OpenSSL, ejecutar `prepare.ps1`, compilar Web y arrancar la API. El preparador genera configuración y credenciales privadas nuevas, aplica las 14 migraciones y permisos mínimos y crea el Administrador `admin.demo`. No hace falta copiar los `.env.example` para este recorrido; esos ejemplos corresponden al desarrollo manual descrito en cada componente.

Mantener la API iniciada en su terminal. En otra terminal desde la raíz, preparar [los perfiles aislados de Chrome y Edge](web/README.md#demostración-https-en-perfiles-aislados) y abrir `https://localhost:3443`. Ingresar con la contraseña generada en `.local/demo/config/administrator.env`, consultada únicamente en el equipo. No hay contraseña pública predeterminada. No instalar la CA en Windows personal ni omitir errores de certificado.

Después de `prepare.ps1`, iniciar Web/API desde una terminal nueva e independiente, según la salvedad PowerShell del README backend. Una variable de proceso vacía puede prevalecer sobre el archivo de configuración; no repetir la preparación sobre la base existente para corregir el arranque.

| Conexión del entorno de demostración | Dirección |
|---|---|
| Web y API, mismo origen | `https://localhost:3443` y `/api` |
| API desde el emulador Android | `https://10.0.2.2:3443/api` |
| PostgreSQL, solo desde backend | `localhost:55446`, TLS `verify-full` |

Solo se escucha en loopback. Si el puerto 3443 está ocupado, identificar el proceso y coordinar su uso; no detener procesos ajenos. Para otra base, el preparador admite un directorio y puerto nuevos según el README backend. Sustituir ese directorio en **todos** los comandos posteriores.

### 3. Instalar Mobile y comprobar la lectura compartida

Seguir [Paquete Android para demostración HTTPS](mobile/README.md#paquete-android-para-demostración-https) desde la raíz del mismo checkout. Generar e instalar el APK propio de demostración en el AVD exclusivo: incorpora solo la CA pública de esta instalación y consume el mismo backend. Expo Go y `npm run build` por sí solos no generan ese APK.

Crear un producto sintético en Web como Administrador y consultarlo en Android. Cerrar sesión en ambos clientes. El catálogo vacío es normal al preparar una base nueva; no hay ventas ni stock precargados. Para comprobar los cuatro recorridos Web y su lectura Android se pueden usar los verificadores enlazados en ambos READMEs, que crean datos sintéticos y requieren autorización explícita de reinicio solo del paquete de demostración.

### 4. Detener y volver a ejecutar

Cerrar el APK y los navegadores exclusivos. Con la API aún iniciada, retirar la confianza de cada perfil mediante los comandos del README Web; comprueban que el certificado vuelve a rechazarse. Desinstalar el paquete de demostración si se quiere retirar su CA de Android. Luego detener API y PostgreSQL según [la parada y recuperación del backend](backend/README.md#demostración-local-con-https).

Para reanudar, iniciar el mismo clúster y API con su configuración original, y crear perfiles de navegador nuevos. No volver a ejecutar `prepare.ps1` sobre el directorio existente. Los certificados de servidor duran 14 días; la renovación está documentada en el backend y requiere reconstruir el APK y los perfiles con la CA nueva. Las carpetas privadas quedan fuera de Git; conservarlas para diagnóstico, sin transferirlas con el código.

## Configuración y arquitectura

| Componente / capa | Ubicación y responsabilidad |
|---|---|
| Presentación Web | `web/src`: pantallas React; `web/src/api`: contratos y transporte HTTP, cookie HttpOnly. |
| Presentación Mobile | `mobile/src`: pantallas, contratos y transporte; solo el token de sesión y la intención de cierre se guardan en SecureStore. |
| API y aplicación | `backend/src/*/http.ts` y `service.ts`: validación, permisos por rol/canal y coordinación de operaciones; autenticación en `auth`. |
| Persistencia | `backend/src/db` y `backend/migrations`: PostgreSQL, transacciones, restricciones y funciones SQL para operaciones comerciales atómicas e historia. |

Web y Mobile llaman a la misma API REST; solo backend accede a PostgreSQL. Las comprobaciones visuales no sustituyen autorización ni reglas en servidor/base. No hay base comercial en los clientes. Para contratos concretos, consultar [backend](backend/README.md) y [autenticación](backend/AUTH.md).

| Configuración | Dónde se define y alcance |
|---|---|
| `VITE_API_BASE_URL` | Web, pública al compilar; `/api` en demostración. [Ejemplo](web/.env.example). |
| `EXPO_PUBLIC_API_URL` | Mobile, pública al compilar; dirección HTTPS del emulador en demostración. [Ejemplo de desarrollo](mobile/.env.example). |
| `SGCI_DEMO_CA_FILE` | Ruta local al certificado **público** para construir el APK; no es una clave privada. |
| `PG*`, `AUTH_*`, `HOST`, `PORT`, `HTTPS_*`, `WEB_DIST_DIR` | Solo backend/proceso local. La demo los genera en `config/backend.env`; [configuración manual](backend/README.md#instalación-y-ejecución-local) y [ejemplo](backend/.env.example). |
| `NODE_EXTRA_CA_CERTS` | Ruta a la CA pública, definida antes de arrancar Node para validar PostgreSQL. |

No versionar contraseñas, tokens, `.env`, claves de certificados ni datos personales. Cambiar una variable pública exige recompilar el cliente; cambiar la configuración de backend exige reiniciarlo. Los ambientes oficiales de Mercado Pago/POS/ARCA requieren credenciales y habilitaciones propias todavía pendientes; estas instrucciones no los simulan.

### Librerías y versiones del incremento

| Componente | Dependencias principales fijadas |
|---|---|
| Backend | Express 5.3.0, pg 8.23.1; TypeScript 6.0.3 ejecutado directamente por Node 24. |
| Web | React/React DOM 19.3.1, Vite 8.3.6, TypeScript 6.0.3; Playwright 1.65.0 para recorridos. |
| Mobile | Expo 58.0.23, React Native 0.88.1, React 19.3.0, SecureStore 58.0.2, safe-area-context 5.11.1. |
| Herramientas comunes | npm 11.12.1, ESLint 10.14.0; archivos `package.json` y `package-lock.json` por componente. |


## Responsabilidad académica y asistencia

Francisco Gerardi y Agustín Gómez son los responsables académicos del SGCI y del contenido presentado.

Durante el desarrollo del proyecto se utilizaron herramientas de inteligencia artificial, particularmente Codex, como asistencia en tareas de implementación, pruebas, verificaciones y documentación técnica. Las decisiones funcionales, la revisión de los resultados y la responsabilidad sobre la entrega corresponden a los integrantes del equipo.

El historial Git registra los cambios y sus atribuciones, pero no implica elaboración exclusivamente manual ni permite cuantificar el aporte de las herramientas utilizadas.

## Uso académico privado

Destinado a los integrantes y a la evaluación docente mediante acceso individual. No se concede autorización de difusión pública ni una licencia general de reutilización. No se incluyen fuentes institucionales originales ni evidencias privadas. El informe PDF es la edición preparada para esta entrega; los originales permanecen intactos. La maquetación del DOCX original no fue verificada en el ensayo y ese editable no se incorpora a esta copia.


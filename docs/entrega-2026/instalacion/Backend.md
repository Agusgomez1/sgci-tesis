> **Acceso vigente:** [despliegue remoto del 28/11/2026](Remoto.md). La guía siguiente conserva la instalación local y los resultados históricos del corte del 27/11/2026.

# Backend y base de datos

Código 79c83e87a747a0d04eb9cbd057187341b4f7682f. Para reproducir el recorrido completo en una base descartable seguí [Instalación Web](Web.md). Node ejecuta `backend/src/server.ts` directamente. Express 5 recibe solicitudes REST y PostgreSQL conserva los hechos comerciales.

## Responsabilidades de instalación

El preparador instala el esquema y aplica las 22 migraciones en orden. La tabla sgci.schema_migrations conserva nombre y checksum. Para un entorno distinto del preparador, usá una base exclusiva con un migrador propietario y un rol de aplicación sin privilegios administrativos. Desde backend instalá con `npm ci`; copiá .env.example y .env.migrate.example a archivos privados separados. Completá host local, puerto, base y contraseña de cada rol. Ejecutá `npm run db:migrate` con el migrador. Usá psql como propietario con `-v ON_ERROR_STOP=1 -v app_role=sgci_app -f permissions.sql`. La aplicación no debe ser propietaria del esquema.

Prepará la primera cuenta con .env.bootstrap privado y `npm run admin:create`. Quitá la contraseña de preparación después de usarla. Configurá el origen Web autorizado y TLS para el acceso a la API. `npm start` exige conexión e historial de esquema válidos. GET /api/health verifica que responde el proceso.

## Validación local

`npm test` ejecuta las pruebas unitarias. `npm run test:integration` requiere una base de pruebas descartable configurada con .env.test, nunca la base del ensayo o comercial. `npm run lint` y `npm run typecheck` validan el código sin emitir un paquete de backend. Los cobros externos permanecen bloqueados en la API.

# Modelo físico de datos

Corte académico del 27/11/2026 · PostgreSQL 18.4 · producto `79c83e87a747a0d04eb9cbd057187341b4f7682f`.

## DER general

El modelo integral del 28/11/2026 reúne en un solo lienzo las 25 tablas, las 230 columnas y las 41 claves foráneas de las 22 migraciones. Para recorrerlo desde el teléfono, abrí el PDF y ampliá la tabla de interés. En diagrams.net podés seleccionar una relación para consultar su restricción y mover las tablas con sus columnas.

[PDF vectorial de gran formato](pdf/DER-General.pdf) · [Editable Draw.io](editables/DER-General.drawio) · [SVG](svg/DER-General.svg) · [Atlas 07 completo](../../07-DER.pdf)

La sección **Claves** distingue PK, FK (F01–F41) e índices únicos (U por tabla). En las claves compuestas el ordinal expresa la posición de la columna. Los puertos de entrada rotulan la FK y la clave referenciada. El círculo, la barra y la pata de cuervo expresan cero, uno y muchos. Una relación identificadora tiene trazo continuo. Las cardinalidades y los nombres de las restricciones también se pueden consultar en el [catálogo de relaciones](../../evidencia/relaciones.csv).

## Vistas complementarias

El mapa, las vistas por dominio y las fichas de tabla se conservan en A3 horizontal. Cada lámina tiene un editable y dos exportaciones vectoriales.

| Lámina | Tema | Editable | Vector | Lectura |
|---|---|---|---|---|
| D00 | Mapa físico del SGCI | [Draw.io](editables/D00.drawio) | [SVG](svg/D00.svg) | [PDF](pdf/D00.pdf) |
| D0 | Cómo se conectan los seis dominios | [Draw.io](editables/D0.drawio) | [SVG](svg/D0.svg) | [PDF](pdf/D0.pdf) |
| D1 | Identidad y acceso | [Draw.io](editables/D1.drawio) | [SVG](svg/D1.svg) | [PDF](pdf/D1.pdf) |
| D1.1 | users | [Draw.io](editables/D1.1.drawio) | [SVG](svg/D1.1.svg) | [PDF](pdf/D1.1.pdf) |
| D1.2 | sessions | [Draw.io](editables/D1.2.drawio) | [SVG](svg/D1.2.svg) | [PDF](pdf/D1.2.pdf) |
| D1.3 | login_limits | [Draw.io](editables/D1.3.drawio) | [SVG](svg/D1.3.svg) | [PDF](pdf/D1.3.pdf) |
| D1.4 | schema_migrations | [Draw.io](editables/D1.4.drawio) | [SVG](svg/D1.4.svg) | [PDF](pdf/D1.4.pdf) |
| D2 | Productos e inventario | [Draw.io](editables/D2.drawio) | [SVG](svg/D2.svg) | [PDF](pdf/D2.pdf) |
| D2.1 | products | [Draw.io](editables/D2.1.drawio) | [SVG](svg/D2.1.svg) | [PDF](pdf/D2.1.pdf) |
| D2.2 | stock_adjustments | [Draw.io](editables/D2.2.drawio) | [SVG](svg/D2.2.svg) | [PDF](pdf/D2.2.pdf) |
| D2.3 | stock_movements | [Draw.io](editables/D2.3.drawio) | [SVG](svg/D2.3.svg) | [PDF](pdf/D2.3.pdf) |
| D3 | Ventas y cobros | [Draw.io](editables/D3.drawio) | [SVG](svg/D3.svg) | [PDF](pdf/D3.pdf) |
| D3.1 | sales | [Draw.io](editables/D3.1.drawio) | [SVG](svg/D3.1.svg) | [PDF](pdf/D3.1.pdf) |
| D3.2 | sale_revisions | [Draw.io](editables/D3.2.drawio) | [SVG](svg/D3.2.svg) | [PDF](pdf/D3.2.pdf) |
| D3.3 | sale_lines | [Draw.io](editables/D3.3.drawio) | [SVG](svg/D3.3.svg) | [PDF](pdf/D3.3.pdf) |
| D3.4 | payments | [Draw.io](editables/D3.4.drawio) | [SVG](svg/D3.4.svg) | [PDF](pdf/D3.4.pdf) |
| D4 | Gastos y devoluciones | [Draw.io](editables/D4.drawio) | [SVG](svg/D4.svg) | [PDF](pdf/D4.pdf) |
| D4.1 | expenses | [Draw.io](editables/D4.1.drawio) | [SVG](svg/D4.1.svg) | [PDF](pdf/D4.1.pdf) |
| D4.2 | refunds | [Draw.io](editables/D4.2.drawio) | [SVG](svg/D4.2.svg) | [PDF](pdf/D4.2.pdf) |
| D5 | Órdenes y ocupación | [Draw.io](editables/D5.drawio) | [SVG](svg/D5.svg) | [PDF](pdf/D5.pdf) |
| D5.1 | external_orders | [Draw.io](editables/D5.1.drawio) | [SVG](svg/D5.1.svg) | [PDF](pdf/D5.1.pdf) |
| D5.2 | external_occupancy | [Draw.io](editables/D5.2.drawio) | [SVG](svg/D5.2.svg) | [PDF](pdf/D5.2.pdf) |
| D5.3 | external_dispatch | [Draw.io](editables/D5.3.drawio) | [SVG](svg/D5.3.svg) | [PDF](pdf/D5.3.pdf) |
| D5.4 | external_adapter_state | [Draw.io](editables/D5.4.drawio) | [SVG](svg/D5.4.svg) | [PDF](pdf/D5.4.pdf) |
| D5.5 | external_command_attempts | [Draw.io](editables/D5.5.drawio) | [SVG](svg/D5.5.svg) | [PDF](pdf/D5.5.pdf) |
| D6 | Sondeo e incidencias | [Draw.io](editables/D6.drawio) | [SVG](svg/D6.svg) | [PDF](pdf/D6.pdf) |
| D6.1 | external_poll_accounts | [Draw.io](editables/D6.1.drawio) | [SVG](svg/D6.1.svg) | [PDF](pdf/D6.1.pdf) |
| D6.2 | external_poll_schedule | [Draw.io](editables/D6.2.drawio) | [SVG](svg/D6.2.svg) | [PDF](pdf/D6.2.pdf) |
| D6.3 | external_checks | [Draw.io](editables/D6.3.drawio) | [SVG](svg/D6.3.svg) | [PDF](pdf/D6.3.pdf) |
| D6.4 | external_reconciliation | [Draw.io](editables/D6.4.drawio) | [SVG](svg/D6.4.svg) | [PDF](pdf/D6.4.pdf) |
| D6.5 | external_incidents | [Draw.io](editables/D6.5.drawio) | [SVG](svg/D6.5.svg) | [PDF](pdf/D6.5.pdf) |
| D6.6 | external_refund_evidence | [Draw.io](editables/D6.6.drawio) | [SVG](svg/D6.6.svg) | [PDF](pdf/D6.6.pdf) |
| D6.7 | external_incident_resolutions | [Draw.io](editables/D6.7.drawio) | [SVG](svg/D6.7.svg) | [PDF](pdf/D6.7.pdf) |

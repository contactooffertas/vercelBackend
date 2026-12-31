# Escalabilidad de Rosario Market

## Cambios de esta fase
- Categorías y estadísticas globales únicamente: lectura compartida por instancia, TTL corto y cache HTTP/CDN para respuestas anónimas sin variantes. Las categorías se comprueban por slug antes de insertar faltantes; no se ejecutan 12 upserts por visita.
- El backend conserva precios, stock, compras, GPS, mensajes, identidades y datos de usuario sin caché compartida. El checkout y las modificaciones conservan el control de promociones.
- El estado público completo de campañas lee sin transacción cuando no debe cambiar estado ni crear aviso; una transición/aviso pendiente usa la ruta transaccional existente. Las coincidencias de entradas del evento en vivo son lineales.
- Los listados públicos acotan el parámetro de cantidad y la búsqueda de nombre literal; se conserva el límite de 1.000 del selector de afiliados. Los listados excluyen historial de precios y notas internas, que siguen disponibles donde correspondan en las rutas privadas. La paginación de catálogo sigue pendiente.
- Los contadores privados del chat se agrupan de 100 conversaciones en 100, con filtros existentes de destinatario, lectura, borrado, corte y caducidad. No se cachean ni se modifica el envío/confirmación.
- Las categorías/estadísticas toleran una demora breve (TTL en memoria y HTTP); los cambios de categoría invalidan la copia de esa instancia. No hay caché distribuida de datos privados.

## Pruebas reproducibles (sin producción)
`node --test test/scalability.test.js`
`node scripts/scale-smoke.js`

El smoke test HTTP en localhost simula 100, 500 y 1.000 solicitudes simultáneas contra el mismo lector de metadatos utilizado en producción, con una base sintética y una instancia. Adicionalmente verifica el tamaño/número de lotes de bandejas hipotéticas. No usa MongoDB, Firebase, Vercel ni datos reales. No certifica capacidad de usuarios simultáneos de la plataforma completa.

## Siguiente etapa y criterios
1. Observar Active CPU, invocaciones, errores, latencia p95 y conexiones Atlas durante tráfico real. El límite gratuito es compartido por equipo.
2. Para capacidad de extremo a extremo usar un entorno separado, con datos sintéticos y MongoDB de pruebas, notificaciones y pagos simulados. Ensayar navegación, búsqueda, chat, campañas y checkout; revisar p95, 429/5xx, CPU, conexiones/IO y precios/stock bajo concurrencia. Nunca hacer carga contra producción ni disparar avisos reales.
3. Si el volumen de catálogo crece, migrar listados y buscador a paginación real/indexación basada en planes de ejecución; mantener compatibilidad con clientes actuales. Si la carga de conversaciones/avisos crece, evaluar canal de tiempo real y colas duraderas con idempotencia.
4. Evaluar capacidad de Atlas y Vercel por mediciones reales; no elevar límites de rate limiting ni cambiar de plan sin justificación. Conservar despliegues previos para rollback.

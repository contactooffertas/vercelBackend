# Rosario Market · eventos promocionales
## Preparación
- Ejecutar `node scripts/migratePromo.js` en la base de staging (MongoDB replica set/Atlas con transacciones).
- Configurar CRON_SECRET en Vercel y confirmar soporte para ejecución cada minuto del cron `/api/promo/tick`. El servidor también procesa transiciones pendientes antes del catálogo/carrito/pedido, como respaldo.
- Verificar notificaciones internas, web push y FCM en staging con dos o más cuentas de prueba. La cola persiste cursores y evita reemitir una notificación interna con la misma clave. La aceptación FCM no prueba su entrega al dispositivo. Si el proceso termina entre persistir y enviar, queda el aviso interno pero el push requiere reconciliación.
- Desplegar backend primero, luego frontend main. La variante de prueba es privada, independiente del evento real. No usa precios ni productos reales y no dispara envíos masivos.
- El precio de referencia es el importe efectivo vigente o el mínimo registrado de los últimos 30 días (a partir de la instalación, no se inventa un historial anterior). Se bloquea edición desde adhesión; para editar antes de LIVE, quitar el producto. Durante LIVE solo la acción específica de stock queda disponible. La moderación administrativa sigue funcionando.
- Límite inicial: 500 productos por campaña, 40 destinatarios por ejecución de cola. Para grandes volúmenes migrar a lotes/worker de mayor capacidad. Verificar expiración, concurrencia, checkout/fan-out real y tiempos de cron antes de habilitar producción.

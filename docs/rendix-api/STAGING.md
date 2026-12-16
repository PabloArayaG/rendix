# Despliegue y operación de Rendix API y MCP

## Administrar las credenciales

En [Configuración → Integraciones y API](https://staging.getrendix.com/#/settings/integrations), verifica el entorno y la organización activa. El propietario o un administrador puede crear una clave por integración, elegir API REST o MCP y definir una vigencia de 30, 90, 180 o 365 días o sin vencimiento. El valor predeterminado es de 90 días. Copia el secreto a tu gestor de secretos cuando se muestre. Después solo se conserva el verificador y, para identificar la clave, sus últimos cuatro caracteres.

Para rotar una clave, genera otra del mismo tipo, actualiza el conector, comprueba su organización con `context` y revoca la anterior. Si se filtró, revócala de inmediato. El cambio de nombre conserva la clave. La revocación es irreversible y solo afecta a esa credencial. Las claves vencidas, revocadas e inactivas aparecen en Historial.

Las claves iniciales siguen dependiendo de su cuenta técnica y se pueden revocar por separado. Las nuevas pertenecen a la organización y siguen vigentes si sale la persona que las creó. La RPC `rendix_credentials_v1` exige una sesión de usuario con rol de propietario o administrador en esa organización. Las claves de integración solo permiten leer datos mediante la API o MCP.

## Configurar un entorno

1. En Supabase revisar las consultas de solo lectura [preflight_pending_changes.sql](../../migrations/preflight_pending_changes.sql), [verify_hardening.sql](../../migrations/verify_hardening.sql), [verify_credit_due_date.sql](../../migrations/verify_credit_due_date.sql) y [verify_storage_private.sql](../../migrations/verify_storage_private.sql). Verificar las políticas por fila de las cuatro tablas, la relación compuesta, los triggers de modificación y de costo neto y la ausencia de fechas de modificación nulas. Evitar scripts de reinicio. Mantener desactivada la descarga si el bucket de documentos es público o sus políticas no están verificadas.
2. Aplicar una sola vez la migración [rendix_read_v1.sql](../../migrations/rendix_read_v1.sql) en cada proyecto. Crea un esquema privado de integraciones y una RPC de lectura con columnas y filtros fijos. No altera las políticas existentes. La función valida la autorización en cada consulta. Solo expone las columnas permitidas y cruza proyectos y gastos por UUID y organización.
3. Solo para iniciar una base sin integraciones, completar los pasos 3 a 5 antes de migrar. Crear una cuenta técnica en Supabase Auth y asignarle una sola membresía viewer en la organización correcta. No usar un propietario. La API solo necesita esos identificadores, nunca la contraseña. Si se elimina la membresía también se elimina la autorización vinculada.
4. Generar dos claves aleatorias independientes del formato rdx_<entorno>_<api|mcp>_<32 bytes en base64url sin relleno>. Guardarlas en el gestor de secretos del cliente. Para cada una calcular un comprobante de acceso SHA-256 hexadecimal en minúsculas del token completo. El comprobante es confidencial. Calcular el verificador final como los 32 bytes SHA-256 del texto UTF-8 formado por el prefijo literal "rendix-v1:" y el comprobante en minúsculas. Guardar solamente los verificadores finales en la tabla privada. No registrar los tokens ni los comprobantes intermedios.
5. Registrar en rendix_private.integrations un id único por integración, organization_id, viewer_id, environment (staging o production), api_verifier y mcp_verifier en formato bytea. Se puede omitir mcp_verifier para una integración exclusivamente REST. Configurar expires_at si se necesita una caducidad. Para revocar de inmediato, establecer enabled en false o retirar la membresía.
6. Aplicar una vez [la migración de credenciales](../../migrations/20261216125550_integration_credentials.sql) después del registro inicial. Verificar antes que exista al menos una integración y que todas correspondan al mismo entorno. Después de migrar, crear las nuevas credenciales desde Configuración. Evitar altas directas en la tabla anterior.
7. Vercel utiliza las variables públicas existentes VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY del proyecto correspondiente. Preview con rama staging selecciona staging. Production con rama master selecciona production. Otras ramas quedan deshabilitadas. El simulador local solo usa memoria. Cada base valida sus propios verificadores por entorno e interfaz. Ninguna clave de integración, contraseña ni clave administrativa se configura para estas funciones en Vercel.

Los clientes deben usar HTTPS y guardar sus claves fuera del repositorio. El límite de 120 peticiones verificadas por minuto es por integración e instancia. Aplicar límites globales y restricciones de red en el perímetro. Proteger también la RPC contra abuso, pues puede recibir solicitudes directas y el límite de Vercel solo protege las rutas de Vercel. No capturar cabeceras privadas ni cuerpos de autenticación en trazas.

## Pruebas y promoción

- En staging con los datos sintéticos originales, ejecutar [la prueba SQL](../../scripts/rendix-api/credentials.staging.sql) como una sola transacción hasta el `rollback`. Comprueba los permisos, el aislamiento por organización e interfaz, el vencimiento y la revocación sin conservar cambios.

- Ejecutar `npm ci`, `npm run api:test` y `npm run build`. El SDK inicia un cliente MCP por HTTP para las tres configuraciones simuladas. La demo local no comprueba el despliegue remoto.
- Publicar primero en `staging`. Verificar en Vercel la rama, el commit y el estado Ready. Mantener la protección de Preview. Cuando corresponda usar el secreto de automatización de Vercel desde el gestor de secretos del ejecutor de pruebas.
- El verificador remoto recibe `RENDIX_REST_TOKEN`, `RENDIX_MCP_TOKEN` y `RENDIX_EXPECT_ORG` en el proceso local. En staging acepta además `VERCEL_AUTOMATION_BYPASS_SECRET`. El verificador no crea registros ni imprime información comercial.
- Ejecutar `npm run api:verify -- staging` con la organización de prueba y el caso DEMO-01 de la [guía](./README.md). Deben coincidir el contexto, el costo neto de 100.000 CLP, el margen de 900.000 CLP, los filtros, la paginación y las respuestas de REST y MCP. Comprobar que un token no sea válido para otra interfaz y que las escrituras se rechacen.
- Solo tras validar staging, promover el mismo código a `master`. Comprobar `health` y `openapi`. Si hay un perfil de producción autorizado, ejecutar `npm run api:verify -- production`. Esta variante comprueba las lecturas reales sin escribir datos ni esperar las cifras sintéticas del ejemplo.
- Para revertir un despliegue, restaurar la versión estable en Vercel y revertir el cambio en Git mediante un commit nuevo. Si una clave queda expuesta, revocarla desde Configuración. Conservar el registro de revocaciones al revertir la interfaz. Restringir también los despliegues anteriores.

## Privacidad y alcance

Las operaciones de negocio son de consulta. Los POST de MCP transportan mensajes del protocolo. Los POST a Supabase invocan la RPC fija de lectura. Los documentos incluyen su número y presencia de adjunto. No se devuelven rutas ni enlaces. Verificar por separado la privacidad del bucket en la aplicación de origen.

Limitar el acceso a personal autorizado para información gerencial. Las descripciones de gastos pueden incluir información sensible. Para clientes que exijan consentimiento interactivo se necesitará autorización OAuth específica para el recurso.

Referencias de operación en [Vercel Functions](https://vercel.com/docs/functions/runtimes/node-js), [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) y [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports).

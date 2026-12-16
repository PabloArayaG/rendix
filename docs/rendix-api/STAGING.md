# Activación y seguridad · Rendix para Solidpro

## Antes de habilitar la URL de pruebas

1. Confirmar el proyecto Supabase de staging y el UUID de la organización de prueba desde la administración de Rendix. Utilizar datos sintéticos. Mantener cuentas, secretos, organizaciones y proyectos independientes de producción.
2. En esa base revisar los resultados de [preflight_pending_changes.sql](../../migrations/preflight_pending_changes.sql), [verify_hardening.sql](../../migrations/verify_hardening.sql), [verify_credit_due_date.sql](../../migrations/verify_credit_due_date.sql) y [verify_storage_private.sql](../../migrations/verify_storage_private.sql). Son consultas de lectura. Comprobar también que RLS esté activo en las cuatro tablas, que el costo real sume netos, que ambos triggers de actualización mantengan `updated_at` y que no haya registros con ese campo nulo. Si hay diferencias, revisarlas individualmente antes de aplicar correcciones. El esquema histórico de reinicio de staging elimina tablas.
3. Crear una cuenta técnica exclusiva en Supabase Auth con contraseña aleatoria. Incorporarla únicamente a la organización de Solidpro con rol `viewer`. No reutilizar la cuenta de Gerardo. La función de organizaciones debe devolver exactamente una fila, el UUID configurado, el nombre Solidpro o Solidpro SpA (admite puntos, espacios y mayúsculas), rol `viewer` y `is_owner=false`.
4. Confirmar con esa cuenta en staging que solo puede consultar filas de Solidpro y que las políticas deniegan crear, cambiar o eliminar registros y archivos. La API comprueba la membresía en cada consulta, valida los UUID y filtra tanto el gasto como su proyecto. Las políticas de Supabase constituyen una segunda comprobación. El servidor no usa `service_role`.
5. Configurar en Vercel el entorno Preview específicamente para la rama `staging`. Verificar que las variables de sistema de Git estén disponibles y que el proyecto procese las funciones de la carpeta `api/`. Mantener producción deshabilitada mientras se valida el piloto.

## Variables

| Variable | Valor |
|---|---|
| `RENDIX_API_ENV` | `staging` exige `VERCEL_ENV=preview` y rama `staging`. `production` exige `VERCEL_ENV=production` y rama `master`. `local` solo fuera de Vercel. Ausente deshabilita la API. |
| `RENDIX_SOLIDPRO_ORG_ID` | UUID de Solidpro en la base de ese entorno, en minúsculas. |
| `RENDIX_VIEWER_ID` | UUID de la cuenta técnica de Auth en minúsculas. |
| `RENDIX_VIEWER_EMAIL`, `RENDIX_VIEWER_PASSWORD` | Credenciales privadas de esa cuenta. |
| `RENDIX_API_TOKEN_SHA256` | Resumen SHA-256 hexadecimal en minúsculas del token aleatorio de 32 bytes codificado en base64url sin relleno. |
| `RENDIX_API_FILES` | Omitir para el piloto. Solo `enabled` permite emitir enlaces firmados. |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Variables públicas existentes del mismo entorno. URL de proyecto HTTPS sin barra final y clave pública anon o publishable. |

Las variables privadas van en el gestor de secretos del servidor. Nunca añadirles el prefijo `VITE_`. Para generar una credencial en un terminal privado sin grabación y guardarla directamente en el gestor de secretos, usar el siguiente comando. El primer valor se entrega al conector mediante un canal seguro y solo el segundo se guarda en Vercel. La demo genera su propio token desechable.

```sh
node -e "const c=require('node:crypto'), t=c.randomBytes(32).toString('base64url'); console.log(t); console.log(c.createHash('sha256').update(t).digest('hex'))"
```

## Validación del piloto y operación

- Una vez configurado y desplegado staging, usar como base `https://staging.getrendix.com`. La ruta completa de proyectos es `https://staging.getrendix.com/api/v1/projects`. Comprobar que responda JSON de la función y que las reglas de Vercel no redirijan a la aplicación web.
- Verificar sin token (401), escritura (405), parámetro de organización (400), UUID de otra organización (lista vacía), documentos desactivados (403) y dos páginas con el mismo instante de actualización. Verificar que al revocar la membresía cese el acceso.
- Cargar desde la aplicación un proyecto ficticio y dos gastos. Comparar costos y márgenes. Editar un gasto y confirmar que se recuperan el gasto y el proyecto por `updated_since`. Validar que un crédito pagado deje de contarse como pendiente.
- Si se aprueban archivos, verificar el bucket privado y un adjunto de cada tipo. Solo se firman rutas de Rendix con UUID de proyecto, prefijo de tipo o UUID de gasto y marca de tiempo, en PDF, JPG, JPEG o PNG. Los formatos históricos incompatibles devuelven 404. Comprobar la caducidad a los 60 segundos.
- Proteger el acceso de servidor a servidor con las restricciones de red o identidad de la plataforma. Para datos reales añadir una segunda barrera de acceso independiente del token, por ejemplo un gateway con identidad de aplicación de Microsoft Entra y origen restringido a ese gateway. Configurar limitación global en el perímetro. El límite local de 120 consultas autenticadas por minuto es por instancia y no sustituye al control global. La API no habilita CORS.
- La aplicación registra identificador de petición, recurso, código y estado. Evitar capturar consultas, cuerpos, enlaces firmados y credenciales en el proxy y en el agente. Limitar el acceso al conector a quienes puedan consultar información gerencial. Los gastos pueden incluir sueldos y descripciones sensibles.
- Para rotar, cambiar el hash y desplegar de nuevo, actualizar el conector y restringir los despliegues históricos que conserven configuraciones anteriores. En una emergencia, retirar primero la membresía del usuario técnico, bloquear el acceso perimetral y deshabilitar la API en Vercel. Desactivar la cuenta técnica cuando ya no se use. Los enlaces ya firmados pueden seguir vigentes hasta su expiración.
- Los únicos POST internos se usan para obtener la sesión de Auth, consultar la RPC de organizaciones y, si está habilitada, firmar la lectura de un objeto. No se publican operaciones de alta, edición o borrado.

## Documentación de referencia

La entrada HTTP usa el formato Web de [Vercel Functions para Node.js](https://vercel.com/docs/functions/runtimes/node-js). La cuenta trabaja con [políticas de acceso por fila de Supabase](https://supabase.com/docs/guides/database/postgres/row-level-security). Las recomendaciones de despliegue siguen la [guía REST de OWASP](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html).

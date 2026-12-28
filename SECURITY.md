# Política de seguridad — LemWriter Mobile

## Cómo reportar una vulnerabilidad

Si encuentras un problema de seguridad (fuga de datos, XSS, permisos
excesivos, claves expuestas), repórtalo **en privado**:

- En GitHub: pestaña **Security → Report a vulnerability** (avisos privados), o
- Abre un issue **sin detalles técnicos** diciendo que hay un reporte de
  seguridad, y te contactaremos.

No publiques el detalle del fallo en un issue abierto antes de que esté
corregido, especialmente si afecta a la APK ya distribuida.

## Alcance

- La app **LemWriter Local** (APK Android) y la PWA web.
- El respaldo y la sincronización con Supabase.
- La publicación de mensajes en la Academia.

## Qué verificar al reportar

1. Versión de la app (`package.json` / nombre de la APK) y dispositivo.
2. Pasos para reproducir y el impacto observado.
3. Si el problema involucra documentos importados o paquetes de estudiante
   compartidos, adjunta un archivo de ejemplo mínimo (sin datos personales).

## Buenas prácticas del proyecto

- Los secretos (clave de firma Android, `GEMINI_API_KEY`, claves de Supabase)
  viven solo en GitHub Secrets / variables de entorno, nunca en el código.
- El HTML de usuario se sanitiza con DOMPurify (`src/lib/sanitizeHtml.ts`)
  al importar documentos y al mostrar el modo lectura.
- La auditoría de dependencias de producción corre en la CI
  (`npm audit --omit=dev`) y Dependabot propone actualizaciones semanales.

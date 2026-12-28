# Publicar una release de LemWriter Local (APK + GitHub Releases)

Este documento explica cómo se genera la APK de release, cómo se firma y
cómo publicarla. Todo ocurre en GitHub Actions: no necesitas compilar en tu
PC ni tocar el keystore a mano.

## Idea general

```
tag local-vX.Y.Z  →  workflow release-apk.yml  →  GitHub Release con la APK
```

- El **tag** manda: de `local-v1.2.0` salen `versionName 1.2.0` y el nombre
  del archivo `LemWriter-Local-v1.2.0.apk`.
- La APK se compila con `./gradlew assembleRelease` y la **firma Gradle**
  usando los secretos del repo (la misma clave fija de siempre, así cada
  versión se instala encima de la anterior sin perder datos).
- Al terminar, el workflow crea la **GitHub Release** con la APK adjunta,
  su archivo `.sha256.txt` y las notas de instalación.

El workflow antiguo `build-apk.yml` (APK *debug* firmada a mano + artefacto)
sigue disponible para pruebas rápidas con **Run workflow**; la release
automática es el camino para repartir versiones a personas.

## Secretos necesarios (una sola vez)

En el repo → **Settings → Secrets and variables → Actions** deben existir:

| Secreto | Qué es |
|---|---|
| `ANDROID_KEYSTORE` | Tu keystore en base64 (`base64 -w0 release.keystore`) |
| `ANDROID_KEYSTORE_PASSWORD` | Contraseña del keystore |
| `ANDROID_KEY_ALIAS` | Alias de la clave |
| `ANDROID_KEY_PASSWORD` | Contraseña de la clave |
| `VITE_SUPABASE_URL` | URL de Supabase (build web) |
| `VITE_SUPABASE_ANON_KEY` | Clave anon de Supabase (build web) |

Son los **mismos** que ya usa `build-apk.yml`; no hay que crear nada nuevo.
Si falta `ANDROID_KEYSTORE`, el workflow de release falla con un error
claro en el paso «Preparar la clave de firma».

> ⚠️ **Guarda una copia del keystore y sus contraseñas fuera de GitHub.**
> Si se pierden, ya no podrás firmar actualizaciones para los teléfonos que
> tienen instalada la app: Android rechazará cualquier APK con otra firma
> y habrá que desinstalar y perder los datos locales. Nunca subas el
> `.keystore` ni `keystore.properties` al repo (ya están en `.gitignore`).

## Publicar una versión nueva (2 minutos)

1. Fusiona en `main` todo lo que quieres incluir.
2. (Opcional pero recomendado) Sube la versión en `package.json`:
   `"version": "1.2.0"`. El tag manda sobre el nombre visible, pero
   mantenerlos iguales evita confusiones.
3. Crea el tag **local** en tu PC o en GitHub (web: *Tags → New tag*):

   ```bash
   git checkout main && git pull
   git tag local-v1.2.0
   git push origin local-v1.2.0
   ```

4. Ve a la pestaña **Actions**: el workflow *Release APK LemWriter Local*
   arranca solo con el tag. Tarda unos 3–6 minutos.
5. Al terminar, abre **Releases** en el repo: ahí está
   `LemWriter Local v1.2.0` con `LemWriter-Local-v1.2.0.apk` y su
   `.sha256.txt`. Comparte el enlace de la release (o el enlace directo
   a la APK) con quien la instala.

### Probar sin publicar

En **Actions → Release APK LemWriter Local → Run workflow** puedes indicar
un tag en el campo `tag` para compilar una release concreta, o dejarlo
vacío para solo compilar y descargar el artefacto de la corrida (no crea
release si la corrida no viene de un tag ni trae tag manual).

## Versiones: cómo se numeran

| Campo | Origen | Ejemplo con `local-v1.2.0` |
|---|---|---|
| `versionName` | El tag (o `package.json` si no hay tag) | `1.2.0` |
| `versionCode` | `github.run_number` en CI; si compilas a mano, Gradle lo calcula del tag: `MAJOR*10000 + MINOR*100 + PATCH` | run_number (p. ej. 42) o `10200` |
| Nombre del archivo | El tag | `LemWriter-Local-v1.2.0.apk` |

Reglas que Android exige y este flujo cumple:

- Cada `versionCode` nuevo debe ser **mayor** que el anterior instalado.
  Por eso CI usa `run_number`: crece solo y nunca se repite.
- El `applicationId` de Local es `com.lemgil.lemwriter.local` (lo pone
  Capacitor con `BUILD_LOCAL=1`). No lo cambies: cambiarlo crea otra app.

## Verificar una APK descargada

1. Compara el SHA-256: en la release viene `LemWriter-Local-vX.Y.Z.apk.sha256.txt`.
   En el teléfono puedes usar cualquier app de «hash», o en una PC:

   ```bash
   sha256sum LemWriter-Local-v1.2.0.apk
   ```

2. El workflow también imprime en el log la verificación con `apksigner`
   y el `versionName`/`versionCode` reales de la APK (`aapt dump badging`).

## Instalar / actualizar en el teléfono

1. Abre el enlace de la GitHub Release en el teléfono y descarga la APK.
2. Si Android bloquea la instalación, permite «instalar aplicaciones
   desconocidas» solo para el navegador o la app de archivos que usaste.
3. Toca la APK: como la firma es la misma, **se actualiza encima** y se
   conservan proyectos, secciones y sesión.

## Si algo sale mal

| Síntoma | Causa probable | Solución |
|---|---|---|
| «Falta el secreto ANDROID_KEYSTORE» | Secreto no creado en Settings | Créalo (ver tabla de secretos) |
| `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | APK firmada con otra clave, o `versionCode` menor | Firma siempre con la clave fija; no reutilices tags ya publicados con un code menor |
| La release no se creó pero la APK sí se compiló | Corrida manual sin tag | Sube el tag `local-vX.Y.Z` o indica el tag en *Run workflow* |
| El SHA-256 no coincide | Descarga corrupta | Vuelve a descargar desde la release |

## Pendiente conocido

- **Minify/R8 apagado** (`minifyEnabled false` en `build.gradle`): activarlo
  reduce la APK, pero en apps Capacitor puede romper plugins sin reglas
  `-keep` probadas en dispositivo. Déjalo apagado hasta probarlo.
- **Play Store**: este flujo publica en GitHub Releases (sideload). Para
  Play haría falta además un AAB (`bundleRelease`), cuenta de desarrollador
  y resolver `MANAGE_EXTERNAL_STORAGE` (ver propuesta P0-2).

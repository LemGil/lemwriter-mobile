package com.lemgil.lemwriter;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import android.util.Log;
import java.io.File;
import java.io.IOException;
import java.util.Locale;

/**
 * Servicio en primer plano tipo "microphone" que posee el MediaRecorder de
 * la etapa 2 (Extendido). Al vivir en un servicio, la grabación sigue con la
 * pantalla apagada o la app en segundo plano, con notificación visible y
 * acciones Pausar/Reanudar/Detener.
 *
 * Formato ADTS AAC (.aac): cada frame lleva su cabecera, así que el archivo
 * sigue legible hasta el último frame aunque la app muera de golpe.
 *
 * El estado compartido es estático y se protege con LOCK: lo leen el plugin
 * (hilo del puente de Capacitor) y lo modifican este servicio (hilo
 * principal, acciones de la notificación). Sin wake lock por defecto: el
 * servicio en primer plano ya mantiene el proceso vivo.
 */
public class ServicioGrabacion extends Service {

    private static final String TAG = "ServicioGrabacion";

    public static final String ACCION_INICIAR = "com.lemgil.lemwriter.grabacion.INICIAR";
    public static final String ACCION_PAUSAR = "com.lemgil.lemwriter.grabacion.PAUSAR";
    public static final String ACCION_REANUDAR = "com.lemgil.lemwriter.grabacion.REANUDAR";
    public static final String ACCION_DETENER = "com.lemgil.lemwriter.grabacion.DETENER";
    public static final String EXTRA_RUTA = "ruta";

    private static final String CANAL_ID = "grabacion_lemwriter";
    private static final int NOTIFICACION_ID = 1001;

    /** Foto del estado que se entrega al plugin (y de ahí a JS). */
    public static final class Estado {

        public final String estado; // inactivo | grabando | pausado | detenida | error
        public final String ruta; // null si inactivo
        public final double duracionSeg; // duración activa, sin contar pausas
        public final long bytes; // solo con sentido al detener

        Estado(String estado, String ruta, double duracionSeg, long bytes) {
            this.estado = estado;
            this.ruta = ruta;
            this.duracionSeg = duracionSeg;
            this.bytes = bytes;
        }
    }

    /** Resultado de pausar/reanudar/detener: o estado o mensaje de error. */
    public static final class Resultado {

        public final Estado estado;
        public final String error;

        private Resultado(Estado estado, String error) {
            this.estado = estado;
            this.error = error;
        }

        static Resultado ok(Estado estado) {
            return new Resultado(estado, null);
        }

        static Resultado error(String error) {
            return new Resultado(null, error);
        }
    }

    /** Avisa al plugin de cambios que JS no pidió (notificación o error). */
    public interface OyenteEstado {
        void alCambiar(Estado estado, String mensajeError);
    }

    /** Completa la llamada iniciar() del plugin cuando el servicio arranca. */
    public interface ResultadoInicio {
        void exito(Estado estado);

        void error(String mensaje);
    }

    private enum EstadoInterno {
        INACTIVO,
        ARRANCANDO,
        GRABANDO,
        PAUSADO
    }

    private static final Object LOCK = new Object();
    private static EstadoInterno estadoInterno = EstadoInterno.INACTIVO;
    private static String rutaActual;
    private static long acumuladoMs; // tiempo activo ya cerrado (sin pausas)
    private static long inicioSegmentoMs; // elapsedRealtime del tramo en curso
    private static ServicioGrabacion instancia;
    private static OyenteEstado oyente;
    private static ResultadoInicio inicioPendiente;

    private MediaRecorder recorder;

    // ------------------------------------------------------------------
    // API estática para el plugin
    // ------------------------------------------------------------------

    public static void registrarOyente(OyenteEstado nuevoOyente) {
        synchronized (LOCK) {
            oyente = nuevoOyente;
        }
    }

    public static void desregistrarOyente(OyenteEstado oyenteAnterior) {
        synchronized (LOCK) {
            if (oyente == oyenteAnterior) {
                oyente = null;
            }
        }
    }

    public static Estado estadoActual() {
        synchronized (LOCK) {
            return fotoLocked();
        }
    }

    /**
     * Reserva el arranque antes de startForegroundService, para que un
     * segundo iniciar() simultáneo se rechace en vez de pisar el primero.
     * Devuelve el mensaje de error, o null si la reserva quedó hecha.
     */
    public static String registrarInicioPendiente(String ruta, ResultadoInicio resultado) {
        synchronized (LOCK) {
            if (estadoInterno != EstadoInterno.INACTIVO) {
                return "Ya hay una grabación en curso. Detenla antes de iniciar otra.";
            }
            estadoInterno = EstadoInterno.ARRANCANDO;
            rutaActual = ruta;
            acumuladoMs = 0;
            inicioPendiente = resultado;
            return null;
        }
    }

    /** Deshace la reserva si el servicio no llegó a arrancar (timeout). */
    public static void cancelarInicioPendiente(ResultadoInicio resultado) {
        synchronized (LOCK) {
            if (inicioPendiente == resultado) {
                inicioPendiente = null;
                if (estadoInterno == EstadoInterno.ARRANCANDO) {
                    estadoInterno = EstadoInterno.INACTIVO;
                    rutaActual = null;
                }
            }
        }
    }

    public static Resultado pausar() {
        synchronized (LOCK) {
            if (instancia == null) {
                return Resultado.error("No hay ninguna grabación en curso.");
            }
            return instancia.pausarLocked(false);
        }
    }

    public static Resultado reanudar() {
        synchronized (LOCK) {
            if (instancia == null) {
                return Resultado.error("No hay ninguna grabación en curso.");
            }
            return instancia.reanudarLocked(false);
        }
    }

    public static Resultado detener() {
        synchronized (LOCK) {
            if (instancia == null) {
                return Resultado.error("No hay ninguna grabación en curso.");
            }
            return instancia.detenerLocked(false);
        }
    }

    // ------------------------------------------------------------------
    // Ciclo de vida del servicio
    // ------------------------------------------------------------------

    @Override
    public void onCreate() {
        super.onCreate();
        synchronized (LOCK) {
            instancia = this;
        }
        crearCanal();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        synchronized (LOCK) {
            instancia = this;
        }
        String accion = intent != null ? intent.getAction() : null;
        if (ACCION_INICIAR.equals(accion)) {
            iniciarGrabacion(intent.getStringExtra(EXTRA_RUTA));
        } else if (ACCION_PAUSAR.equals(accion)) {
            synchronized (LOCK) {
                pausarLocked(true);
            }
        } else if (ACCION_REANUDAR.equals(accion)) {
            synchronized (LOCK) {
                reanudarLocked(true);
            }
        } else if (ACCION_DETENER.equals(accion)) {
            synchronized (LOCK) {
                detenerLocked(true);
            }
        } else {
            // Arranque sin acción (p. ej. reinicio por el sistema): si no se
            // está grabando, no hay nada que mantener vivo.
            synchronized (LOCK) {
                if (recorder == null && estadoInterno == EstadoInterno.INACTIVO) {
                    stopSelf();
                }
            }
        }
        // No recrear el servicio si el sistema lo mata: el MediaRecorder no
        // sobreviviría y el archivo ADTS ya quedó legible hasta donde llegó.
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        synchronized (LOCK) {
            boolean estabaActiva =
                estadoInterno == EstadoInterno.GRABANDO || estadoInterno == EstadoInterno.PAUSADO;
            String ruta = rutaActual;
            double duracionSeg = duracionActualMsLocked() / 1000.0;
            liberarRecorderLocked();
            ResultadoInicio pendiente = inicioPendiente;
            inicioPendiente = null;
            estadoInterno = EstadoInterno.INACTIVO;
            rutaActual = null;
            acumuladoMs = 0;
            if (instancia == this) {
                instancia = null;
            }
            if (pendiente != null) {
                pendiente.error("El servicio de grabación se detuvo antes de iniciar.");
            } else if (estabaActiva) {
                // Parada no pedida por JS ni por la notificación (el detener
                // normal ya deja el estado inactivo antes de stopSelf).
                emitirLocked(
                    new Estado("error", ruta, duracionSeg, 0),
                    "El servicio de grabación se detuvo inesperadamente. " +
                        "El audio grabado hasta ese momento se conserva en el archivo."
                );
            }
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ------------------------------------------------------------------
    // Grabación
    // ------------------------------------------------------------------

    private void iniciarGrabacion(String rutaIntent) {
        synchronized (LOCK) {
            if (estadoInterno == EstadoInterno.GRABANDO || estadoInterno == EstadoInterno.PAUSADO) {
                completarInicioErrorLocked("Ya hay una grabación en curso. Detenla antes de iniciar otra.");
                return;
            }
            String ruta = rutaIntent != null ? rutaIntent : rutaActual;
            estadoInterno = EstadoInterno.ARRANCANDO;
            rutaActual = ruta;
            acumuladoMs = 0;

            // Primero a primer plano: tras startForegroundService hay un
            // plazo corto (~5 s) para llamar a startForeground o el sistema
            // mata el proceso. En Android 14+ exige además RECORD_AUDIO
            // concedido; si falta, salta SecurityException y se reporta.
            try {
                crearCanal();
                startForegroundCompat(crearNotificacion(true, 0));
            } catch (Exception e) {
                fallarInicioLocked(
                    "No se pudo iniciar el servicio de grabación en primer plano: " + mensajeDe(e)
                );
                return;
            }

            String errorRuta = validarRuta(ruta);
            if (errorRuta != null) {
                fallarInicioLocked(errorRuta);
                return;
            }

            MediaRecorder nuevo = null;
            try {
                // Constructor con Context desde API 31 (atribución del uso
                // del micrófono); el vacío está deprecado desde entonces.
                nuevo = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                    ? new MediaRecorder(this)
                    : new MediaRecorder();
                // MIC (no VOICE_RECOGNITION): conserva el procesado por
                // defecto del teléfono (ganancia/reducción de ruido), que
                // ayuda a un sermón grabado a distancia.
                nuevo.setAudioSource(MediaRecorder.AudioSource.MIC);
                nuevo.setOutputFormat(MediaRecorder.OutputFormat.AAC_ADTS);
                nuevo.setOutputFile(ruta);
                nuevo.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
                nuevo.setAudioChannels(1);
                nuevo.setAudioSamplingRate(44100);
                nuevo.setAudioEncodingBitRate(64000);
                nuevo.setOnErrorListener((mr, what, extra) -> manejarErrorRecorder(what));
                nuevo.prepare();
                nuevo.start();
            } catch (IOException | RuntimeException e) {
                if (nuevo != null) {
                    try {
                        nuevo.release();
                    } catch (RuntimeException ignorado) {}
                }
                fallarInicioLocked("No se pudo preparar la grabación: " + mensajeDe(e));
                return;
            }

            recorder = nuevo;
            estadoInterno = EstadoInterno.GRABANDO;
            inicioSegmentoMs = SystemClock.elapsedRealtime();
            actualizarNotificacionLocked();
            ResultadoInicio pendiente = inicioPendiente;
            inicioPendiente = null;
            if (pendiente != null) {
                pendiente.exito(fotoLocked());
            }
        }
    }

    private Resultado pausarLocked(boolean desdeNotificacion) {
        if (estadoInterno == EstadoInterno.PAUSADO) {
            return Resultado.error("La grabación ya está en pausa.");
        }
        if (estadoInterno == EstadoInterno.ARRANCANDO) {
            return Resultado.error("La grabación aún se está iniciando; espera un momento.");
        }
        if (estadoInterno != EstadoInterno.GRABANDO || recorder == null) {
            return Resultado.error("No hay ninguna grabación en curso.");
        }
        try {
            recorder.pause(); // API 24+; minSdk 26
        } catch (RuntimeException e) {
            String mensaje = "No se pudo pausar la grabación: " + mensajeDe(e);
            if (desdeNotificacion) {
                // La grabación sigue: se emite el estado real con el aviso,
                // no "error", para que JS no la dé por terminada.
                emitirLocked(fotoLocked(), mensaje);
            }
            return Resultado.error(mensaje);
        }
        acumuladoMs += SystemClock.elapsedRealtime() - inicioSegmentoMs;
        estadoInterno = EstadoInterno.PAUSADO;
        actualizarNotificacionLocked();
        Estado foto = fotoLocked();
        if (desdeNotificacion) {
            emitirLocked(foto, null);
        }
        return Resultado.ok(foto);
    }

    private Resultado reanudarLocked(boolean desdeNotificacion) {
        if (estadoInterno == EstadoInterno.GRABANDO) {
            return Resultado.error("La grabación ya está en curso.");
        }
        if (estadoInterno == EstadoInterno.ARRANCANDO) {
            return Resultado.error("La grabación aún se está iniciando; espera un momento.");
        }
        if (estadoInterno != EstadoInterno.PAUSADO || recorder == null) {
            return Resultado.error("No hay ninguna grabación en pausa.");
        }
        try {
            recorder.resume(); // API 24+; minSdk 26
        } catch (RuntimeException e) {
            String mensaje = "No se pudo reanudar la grabación: " + mensajeDe(e);
            if (desdeNotificacion) {
                emitirLocked(fotoLocked(), mensaje);
            }
            return Resultado.error(mensaje);
        }
        inicioSegmentoMs = SystemClock.elapsedRealtime();
        estadoInterno = EstadoInterno.GRABANDO;
        actualizarNotificacionLocked();
        Estado foto = fotoLocked();
        if (desdeNotificacion) {
            emitirLocked(foto, null);
        }
        return Resultado.ok(foto);
    }

    private Resultado detenerLocked(boolean desdeNotificacion) {
        if (estadoInterno == EstadoInterno.ARRANCANDO) {
            return Resultado.error("La grabación aún se está iniciando; espera un momento.");
        }
        if (estadoInterno == EstadoInterno.INACTIVO || recorder == null) {
            return Resultado.error("No hay ninguna grabación en curso.");
        }
        String ruta = rutaActual;
        if (estadoInterno == EstadoInterno.GRABANDO) {
            acumuladoMs += SystemClock.elapsedRealtime() - inicioSegmentoMs;
        }
        double duracionSeg = acumuladoMs / 1000.0;

        boolean paradaOk = true;
        try {
            if (estadoInterno == EstadoInterno.PAUSADO) {
                // Algunos fabricantes lanzan IllegalStateException si se
                // detiene en pausa; reanudar antes lo evita y apenas añade
                // audio. Si reanudar falla, se intenta detener igualmente.
                try {
                    recorder.resume();
                } catch (RuntimeException ignorado) {}
            }
            recorder.stop();
        } catch (RuntimeException e) {
            // Típico si la grabación fue demasiado corta y no hay frames
            // válidos. No se borra el archivo: decide JS/Lem.
            paradaOk = false;
            Log.w(TAG, "MediaRecorder.stop() falló al detener", e);
        } finally {
            liberarRecorderLocked();
        }

        long bytes = 0;
        if (ruta != null) {
            File archivo = new File(ruta);
            if (archivo.isFile()) {
                bytes = archivo.length();
            }
        }

        estadoInterno = EstadoInterno.INACTIVO;
        rutaActual = null;
        acumuladoMs = 0;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();

        if (!paradaOk && bytes == 0) {
            String mensaje =
                "La grabación fue demasiado corta y no se guardó audio válido. " +
                "El archivo se conserva en " + ruta + ".";
            if (desdeNotificacion) {
                emitirLocked(new Estado("error", ruta, duracionSeg, 0), mensaje);
            }
            return Resultado.error(mensaje);
        }
        // Si stop() falló pero hay bytes, el ADTS conserva frames legibles:
        // se entrega como detenida con su tamaño y duración.
        Estado foto = new Estado("detenida", ruta, duracionSeg, bytes);
        if (desdeNotificacion) {
            emitirLocked(foto, null);
        }
        return Resultado.ok(foto);
    }

    /** Error asíncrono del MediaRecorder (p. ej. el micrófono se corta). */
    private void manejarErrorRecorder(int what) {
        synchronized (LOCK) {
            if (estadoInterno == EstadoInterno.INACTIVO) {
                return;
            }
            String ruta = rutaActual;
            double duracionSeg = duracionActualMsLocked() / 1000.0;
            if (recorder != null) {
                try {
                    recorder.stop();
                } catch (RuntimeException ignorado) {}
                liberarRecorderLocked();
            }
            ResultadoInicio pendiente = inicioPendiente;
            inicioPendiente = null;
            estadoInterno = EstadoInterno.INACTIVO;
            rutaActual = null;
            acumuladoMs = 0;
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            String mensaje =
                "Error de grabación (código " + what + "). " +
                "El audio grabado hasta ese momento se conserva en el archivo.";
            if (pendiente != null) {
                pendiente.error(mensaje);
            } else {
                emitirLocked(new Estado("error", ruta, duracionSeg, 0), mensaje);
            }
        }
    }

    private void fallarInicioLocked(String mensaje) {
        liberarRecorderLocked();
        estadoInterno = EstadoInterno.INACTIVO;
        rutaActual = null;
        acumuladoMs = 0;
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (RuntimeException ignorado) {}
        stopSelf();
        completarInicioErrorLocked(mensaje);
    }

    private void completarInicioErrorLocked(String mensaje) {
        ResultadoInicio pendiente = inicioPendiente;
        inicioPendiente = null;
        if (pendiente != null) {
            pendiente.error(mensaje);
        }
    }

    private void liberarRecorderLocked() {
        if (recorder != null) {
            try {
                recorder.release();
            } catch (RuntimeException ignorado) {}
            recorder = null;
        }
    }

    private String validarRuta(String ruta) {
        if (ruta == null || ruta.trim().isEmpty()) {
            return "Falta la ruta del archivo de grabación.";
        }
        File archivo = new File(ruta);
        File carpeta = archivo.getParentFile();
        if (carpeta != null && !carpeta.isDirectory()) {
            // JS ya prepara Documents/LemWriter/Grabaciones/, pero crearla
            // aquí evita fallar si aún no existe.
            if (!carpeta.mkdirs() && !carpeta.isDirectory()) {
                return "No se pudo crear la carpeta de grabaciones: " + carpeta.getAbsolutePath();
            }
        }
        if (archivo.isFile() && archivo.length() > 0) {
            // MediaRecorder truncaría el archivo: no pisar una grabación
            // anterior. Un archivo vacío precreado por JS sí se acepta.
            return "Ya existe una grabación en " + ruta + "; usa otro nombre de archivo.";
        }
        return null;
    }

    // ------------------------------------------------------------------
    // Estado y eventos
    // ------------------------------------------------------------------

    private static Estado fotoLocked() {
        switch (estadoInterno) {
            case GRABANDO:
            case ARRANCANDO:
                // Durante el arranque (muy breve) se informa "grabando":
                // el contrato JS no tiene estado "iniciando".
                return new Estado("grabando", rutaActual, duracionActualMsLocked() / 1000.0, 0);
            case PAUSADO:
                return new Estado("pausado", rutaActual, acumuladoMs / 1000.0, 0);
            default:
                return new Estado("inactivo", null, 0, 0);
        }
    }

    private static long duracionActualMsLocked() {
        if (estadoInterno == EstadoInterno.GRABANDO) {
            return acumuladoMs + (SystemClock.elapsedRealtime() - inicioSegmentoMs);
        }
        return acumuladoMs;
    }

    private static void emitirLocked(Estado estado, String mensajeError) {
        OyenteEstado oyenteActual = oyente;
        if (oyenteActual != null) {
            oyenteActual.alCambiar(estado, mensajeError);
        }
    }

    private static String mensajeDe(Exception e) {
        String mensaje = e.getMessage();
        return mensaje != null && !mensaje.isEmpty() ? mensaje : e.getClass().getSimpleName();
    }

    // ------------------------------------------------------------------
    // Notificación
    // ------------------------------------------------------------------

    private void crearCanal() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CANAL_ID) != null) {
            return;
        }
        NotificationChannel canal = new NotificationChannel(
            CANAL_ID,
            "Grabación de sermones",
            NotificationManager.IMPORTANCE_LOW // visible, sin sonido
        );
        canal.setDescription("Grabación en curso de LemWriter Local, con pausa y detención.");
        manager.createNotificationChannel(canal);
    }

    private void startForegroundCompat(Notification notificacion) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // Tipo microphone (API 29+): coincide con el manifest y es lo
            // que Android 14+ exige para capturar micrófono en segundo plano.
            startForeground(NOTIFICACION_ID, notificacion, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } else {
            startForeground(NOTIFICACION_ID, notificacion);
        }
    }

    private void actualizarNotificacionLocked() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            boolean grabando = estadoInterno == EstadoInterno.GRABANDO;
            manager.notify(NOTIFICACION_ID, crearNotificacion(grabando, acumuladoMs));
        }
    }

    private Notification crearNotificacion(boolean grabando, long acumulado) {
        Intent abrirApp = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent toque = PendingIntent.getActivity(
            this,
            0,
            abrirApp,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification.Builder builder = new Notification.Builder(this, CANAL_ID)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(toque)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            // Visible y accionable con la pantalla bloqueada/apagada.
            .setVisibility(Notification.VISIBILITY_PUBLIC);

        if (grabando) {
            builder
                .setContentTitle("Grabando sermón — LemWriter Local")
                .setContentText("Grabación en curso. Toca para abrir la app.")
                // Cronómetro con la duración activa: al reanudar, la base
                // descuenta lo ya acumulado y las pausas no cuentan.
                .setWhen(System.currentTimeMillis() - acumulado)
                .setShowWhen(true)
                .setUsesChronometer(true)
                .addAction(
                    android.R.drawable.ic_media_pause,
                    "Pausar",
                    pendingIntentAccion(ACCION_PAUSAR, 1)
                );
        } else {
            builder
                .setContentTitle("Grabación en pausa")
                .setContentText(
                    "Duración: " + formatearDuracion(acumulado) + ". Toca para abrir la app."
                )
                .setShowWhen(false)
                .setUsesChronometer(false)
                .addAction(
                    android.R.drawable.ic_media_play,
                    "Reanudar",
                    pendingIntentAccion(ACCION_REANUDAR, 2)
                );
        }
        builder.addAction(
            android.R.drawable.ic_menu_close_clear_cancel,
            "Detener",
            pendingIntentAccion(ACCION_DETENER, 3)
        );
        return builder.build();
    }

    private PendingIntent pendingIntentAccion(String accion, int requestCode) {
        Intent intent = new Intent(this, ServicioGrabacion.class).setAction(accion);
        // getService (no getForegroundService): el servicio ya está en
        // primer plano, así que no hay que volver a llamar a
        // startForeground por cada acción de la notificación.
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static String formatearDuracion(long ms) {
        long segundosTotales = ms / 1000;
        long horas = segundosTotales / 3600;
        long minutos = (segundosTotales % 3600) / 60;
        long segundos = segundosTotales % 60;
        if (horas > 0) {
            return String.format(Locale.US, "%d:%02d:%02d", horas, minutos, segundos);
        }
        return String.format(Locale.US, "%d:%02d", minutos, segundos);
    }
}

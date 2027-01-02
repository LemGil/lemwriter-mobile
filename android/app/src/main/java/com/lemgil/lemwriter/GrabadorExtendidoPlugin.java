package com.lemgil.lemwriter;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Plugin Capacitor propio "GrabadorExtendido" (etapa 2, sin dependencias
 * nuevas). Solo traduce entre JS y ServicioGrabacion, que es quien posee el
 * MediaRecorder en primer plano.
 *
 * Contrato JS:
 * - solicitarPermisos() -> {microfono, notificaciones}
 * - iniciar({ruta}) / pausar() / reanudar() / detener() / estado()
 * - evento 'estadoGrabacion' {estado, ruta, duracionSeg, mensaje?} cuando el
 *   cambio viene de la notificación o de un error asíncrono de grabación.
 */
@CapacitorPlugin(
    name = "GrabadorExtendido",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microfono"),
        // POST_NOTIFICATIONS existe desde Android 13 (API 33); en versiones
        // anteriores la constante se incrusta como texto y no se pide.
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notificaciones")
    }
)
public class GrabadorExtendidoPlugin extends Plugin {

    // Margen para que el servicio arranque y prepare el MediaRecorder.
    private static final long TIMEOUT_INICIO_MS = 10000;

    private final ServicioGrabacion.OyenteEstado oyente = (estado, mensajeError) -> {
        JSObject datos = aJS(estado, "detenida".equals(estado.estado));
        if (mensajeError != null) {
            datos.put("mensaje", mensajeError);
        }
        notifyListeners("estadoGrabacion", datos);
    };

    @Override
    public void load() {
        ServicioGrabacion.registrarOyente(oyente);
    }

    @Override
    protected void handleOnDestroy() {
        ServicioGrabacion.desregistrarOyente(oyente);
        super.handleOnDestroy();
    }

    @PluginMethod
    public void solicitarPermisos(PluginCall call) {
        List<String> aliases = new ArrayList<>();
        if (getPermissionState("microfono") != PermissionState.GRANTED) {
            aliases.add("microfono");
        }
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notificaciones") != PermissionState.GRANTED
        ) {
            aliases.add("notificaciones");
        }
        if (aliases.isEmpty()) {
            resolverPermisos(call);
        } else {
            requestPermissionForAliases(aliases.toArray(new String[0]), call, "permisosCallback");
        }
    }

    @PermissionCallback
    public void permisosCallback(PluginCall call) {
        resolverPermisos(call);
    }

    private void resolverPermisos(PluginCall call) {
        JSObject resultado = new JSObject();
        resultado.put(
            "microfono",
            getPermissionState("microfono") == PermissionState.GRANTED ? "granted" : "denied"
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            resultado.put(
                "notificaciones",
                getPermissionState("notificaciones") == PermissionState.GRANTED ? "granted" : "denied"
            );
        } else {
            resultado.put("notificaciones", "no-aplica");
        }
        call.resolve(resultado);
    }

    @PluginMethod
    public void iniciar(PluginCall call) {
        String ruta = call.getString("ruta");
        if (ruta == null || ruta.trim().isEmpty()) {
            call.reject("Falta la ruta del archivo de grabación.");
            return;
        }
        if (getContext().checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            call.reject(
                "Permiso de micrófono denegado. Concede el permiso de micrófono para grabar."
            );
            return;
        }

        // La llamada se completa cuando el servicio confirma que el
        // MediaRecorder ya graba (o falla al preparar); el timeout evita
        // que la promesa JS quede colgada si el servicio no arranca.
        AtomicBoolean completado = new AtomicBoolean(false);
        Handler handler = new Handler(Looper.getMainLooper());
        ServicioGrabacion.ResultadoInicio resultado = new ServicioGrabacion.ResultadoInicio() {
            @Override
            public void exito(ServicioGrabacion.Estado estado) {
                if (completado.compareAndSet(false, true)) {
                    handler.removeCallbacksAndMessages(null);
                    call.resolve(aJS(estado, false));
                }
            }

            @Override
            public void error(String mensaje) {
                if (completado.compareAndSet(false, true)) {
                    handler.removeCallbacksAndMessages(null);
                    call.reject(mensaje);
                }
            }
        };

        String errorPrevio = ServicioGrabacion.registrarInicioPendiente(ruta, resultado);
        if (errorPrevio != null) {
            call.reject(errorPrevio);
            return;
        }

        handler.postDelayed(
            () -> {
                if (completado.compareAndSet(false, true)) {
                    ServicioGrabacion.cancelarInicioPendiente(resultado);
                    call.reject("El servicio de grabación no respondió a tiempo.");
                }
            },
            TIMEOUT_INICIO_MS
        );

        try {
            Intent intent = new Intent(getContext(), ServicioGrabacion.class)
                .setAction(ServicioGrabacion.ACCION_INICIAR)
                .putExtra(ServicioGrabacion.EXTRA_RUTA, ruta);
            // La app está en primer plano (Lem pulsó grabar), como exige
            // Android 12+ para arrancar un servicio en primer plano.
            // startForegroundService existe desde API 26 = minSdk.
            getContext().startForegroundService(intent);
        } catch (Exception e) {
            if (completado.compareAndSet(false, true)) {
                handler.removeCallbacksAndMessages(null);
                ServicioGrabacion.cancelarInicioPendiente(resultado);
                String mensaje = e.getMessage();
                call.reject(
                    "No se pudo iniciar el servicio de grabación" +
                        (mensaje != null && !mensaje.isEmpty() ? ": " + mensaje : ".")
                );
            }
        }
    }

    @PluginMethod
    public void pausar(PluginCall call) {
        resolverResultado(call, ServicioGrabacion.pausar(), false);
    }

    @PluginMethod
    public void reanudar(PluginCall call) {
        resolverResultado(call, ServicioGrabacion.reanudar(), false);
    }

    @PluginMethod
    public void detener(PluginCall call) {
        resolverResultado(call, ServicioGrabacion.detener(), true);
    }

    @PluginMethod
    public void estado(PluginCall call) {
        call.resolve(aJS(ServicioGrabacion.estadoActual(), false));
    }

    private void resolverResultado(PluginCall call, ServicioGrabacion.Resultado resultado, boolean incluirBytes) {
        if (resultado.error != null) {
            call.reject(resultado.error);
        } else {
            call.resolve(aJS(resultado.estado, incluirBytes));
        }
    }

    private JSObject aJS(ServicioGrabacion.Estado estado, boolean incluirBytes) {
        JSObject datos = new JSObject();
        datos.put("estado", estado.estado);
        if (estado.ruta != null) {
            datos.put("ruta", estado.ruta);
        }
        datos.put("duracionSeg", estado.duracionSeg);
        if (incluirBytes) {
            datos.put("bytes", estado.bytes);
        }
        return datos;
    }
}

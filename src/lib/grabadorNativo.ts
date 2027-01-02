// Puente JS del plugin nativo propio «GrabadorExtendido» (etapa 2).
// El plugin Android graba con MediaRecorder (ADTS AAC) dentro de un
// servicio en primer plano tipo microphone, para seguir grabando con la
// pantalla apagada. Sin dependencias nuevas: solo Android SDK.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export type EstadoGrabadorNativo = 'inactivo' | 'grabando' | 'pausado' | 'detenida' | 'error'

export interface ResultadoGrabador {
  estado: EstadoGrabadorNativo
  ruta?: string
  duracionSeg: number
  bytes?: number
  mensaje?: string
}

export interface PermisosGrabador {
  microfono: 'granted' | 'denied'
  notificaciones: 'granted' | 'denied' | 'no-aplica'
}

export interface GrabadorExtendidoPlugin {
  solicitarPermisos(): Promise<PermisosGrabador>
  iniciar(opciones: { ruta: string }): Promise<ResultadoGrabador>
  pausar(): Promise<ResultadoGrabador>
  reanudar(): Promise<ResultadoGrabador>
  detener(): Promise<ResultadoGrabador>
  estado(): Promise<ResultadoGrabador>
  addListener(
    evento: 'estadoGrabacion',
    escucha: (datos: ResultadoGrabador) => void,
  ): Promise<PluginListenerHandle>
}

export const GrabadorExtendido = registerPlugin<GrabadorExtendidoPlugin>('GrabadorExtendido')

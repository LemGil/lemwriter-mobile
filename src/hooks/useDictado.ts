import { useRef, useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { Capacitor } from '@capacitor/core';
import {
  asegurarCarpetaGrabaciones,
  borrarGrabacion as borrarGrabacionFs,
  cambiarEstado,
  crearGrabacion,
  crearGrabacionSubida,
  extensionAudioSubido,
  guardarAudioSubido,
  guardarMetadatos,
  leerAudioGrabacion,
  listarGrabaciones,
  nuevoIdGrabacion,
  puedeTranscribir,
  puedeVolverATranscribir,
  reconciliarAlAbrir,
  textoPendienteDeInsertar,
  uriAbsolutaGrabacion,
  type Grabacion,
} from '../lib/grabaciones';
import {
  TranscripcionCancelada,
  decodificarAMono16k,
  transcribirConTinyAsr,
} from '../lib/tinyasrCliente';

export type EstadoExtendido = 'inactivo' | 'grabando' | 'pausado' | 'transcribiendo' | 'error';

export function useDictado(
  onResult: (text: string) => void,
  onStop?: () => void,
  promptHint?: string
) {
  const [dictando, setDictando] = useState(false);
  const [reintentando, setReintentando] = useState(false);
  const [modoExtendido, setModoExtendido] = useState(false);
  const [transcribiendo, setTranscribiendo] = useState(false);
  const [tiempoGrabacion, setTiempoGrabacion] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  // Extendido (etapa 2): grabación nativa guardada + TinyASR al detener.
  const [extendidoEstado, setExtendidoEstado] = useState<EstadoExtendido>('inactivo');
  const [progresoTranscripcion, setProgresoTranscripcion] = useState<number | null>(null);
  const [detalleExtendido, setDetalleExtendido] = useState('');
  const [grabaciones, setGrabaciones] = useState<Grabacion[]>([]);
  const extendidoEstadoRef = useRef<EstadoExtendido>('inactivo');
  const grabacionActualRef = useRef<Grabacion | null>(null);
  const abortTranscripcionRef = useRef<AbortController | null>(null);
  const finalizandoRef = useRef<string | null>(null);
  const transcribiendoIdRef = useRef<string | null>(null);
  const extendidoTimerRef = useRef<any>(null);

  const fijarExtendidoEstado = (estado: EstadoExtendido) => {
    extendidoEstadoRef.current = estado;
    setExtendidoEstado(estado);
  };

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerIntervalRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const speechRecognitionRef = useRef<any>(null);
  const modoActualRef = useRef<'dictado' | 'extendido'>('dictado');
  const activeNativeRef = useRef<boolean>(false);
  const nativeListenMonitorRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const nativeRestartTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nativeStartInFlightRef = useRef(false);
  const nativeRestartPendingRef = useRef(false);
  const nativeRestartFailuresRef = useRef(0);
  const nativeListeningRef = useRef(false);
  const nativeListeningCheckRef = useRef(false);
  const dictandoActivoRef = useRef<boolean>(false);
  const interimTranscriptRef = useRef<string>('');

  const onResultRef = useRef(onResult);
  const onStopRef = useRef(onStop);
  const promptHintRef = useRef(promptHint);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  useEffect(() => {
    onStopRef.current = onStop;
  }, [onStop]);

  useEffect(() => {
    promptHintRef.current = promptHint;
  }, [promptHint]);

  // Helper para convertir Blob a Base64 sin prefijo data URL
  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  const actualizarGrabacionEnLista = (g: Grabacion) => {
    setGrabaciones((prev) => {
      const resto = prev.filter((x) => x.id !== g.id);
      return [g, ...resto].sort((a, b) => b.creadaEn.localeCompare(a.creadaEn));
    });
    if (grabacionActualRef.current?.id === g.id) grabacionActualRef.current = g;
  };

  /** Fusiona la lista cargada de disco sin pisar cambios ya hechos en sesión. */
  const fusionarGrabacionesCargadas = (cargadas: Grabacion[]) => {
    setGrabaciones((prev) => {
      const idsPrev = new Set(prev.map((g) => g.id));
      return [...prev, ...cargadas.filter((g) => !idsPrev.has(g.id))].sort((a, b) =>
        b.creadaEn.localeCompare(a.creadaEn),
      );
    });
  };

  const persistirGrabacion = async (g: Grabacion) => {
    actualizarGrabacionEnLista(g);
    try {
      await guardarMetadatos(g);
    } catch (e) {
      console.warn('No se pudieron guardar los metadatos de la grabación:', e);
    }
    return g;
  };

  const iniciarTimerExtendido = () => {
    if (extendidoTimerRef.current) return;
    extendidoTimerRef.current = setInterval(() => {
      if (extendidoEstadoRef.current === 'grabando') {
        setTiempoGrabacion((prev) => prev + 1);
      }
    }, 1000);
  };

  const detenerTimerExtendido = () => {
    if (extendidoTimerRef.current) {
      clearInterval(extendidoTimerRef.current);
      extendidoTimerRef.current = null;
    }
  };

  // Detener todos los recursos de audio y animación
  const liberarRecursos = useCallback(() => {
    dictandoActivoRef.current = false;
    interimTranscriptRef.current = '';

    if (Capacitor.isNativePlatform()) {
      activeNativeRef.current = false;
      import('@capacitor-community/speech-recognition').then(({ SpeechRecognition }) => {
        SpeechRecognition.stop().catch(() => {});
        SpeechRecognition.removeAllListeners().catch(() => {});
      }).catch(() => {});
    }

    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }

    if (nativeListenMonitorRef.current) {
      clearInterval(nativeListenMonitorRef.current);
      nativeListenMonitorRef.current = null;
    }

    if (nativeRestartTimeoutRef.current) {
      clearTimeout(nativeRestartTimeoutRef.current);
      nativeRestartTimeoutRef.current = null;
    }

    nativeStartInFlightRef.current = false;
    nativeRestartPendingRef.current = false;
    nativeRestartFailuresRef.current = 0;
    nativeListeningRef.current = false;
    nativeListeningCheckRef.current = false;
    setReintentando(false);

    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (e) {}
      });
      audioStreamRef.current = null;
    }

    if (audioContextRef.current) {
      try {
        audioContextRef.current.close().catch(() => {});
      } catch (e) {}
      audioContextRef.current = null;
    }

    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onend = null;
        speechRecognitionRef.current.onerror = null;
        speechRecognitionRef.current.onresult = null;
        speechRecognitionRef.current.stop();
      } catch (e) {}
      speechRecognitionRef.current = null;
    }

    analyserRef.current = null;
    setAudioLevel(0);
  }, []);

  // Cleanup al desmontar el hook
  useEffect(() => {
    return () => {
      liberarRecursos();
    };
  }, [liberarRecursos]);

  // Seleccionar MIME type de audio compatible con el navegador actual
  const obtenerMimeTypeCompatible = (): string => {
    if (typeof MediaRecorder === 'undefined') return '';
    const types = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/aac',
      'audio/ogg;codecs=opus',
      'audio/wav'
    ];
    for (const type of types) {
      if (MediaRecorder.isTypeSupported(type)) {
        return type;
      }
    }
    return '';
  };

  // Iniciar reconocimiento de voz Web Speech API (Dictado directo sin Gemini)
  const iniciarWebSpeechDictado = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) return false;

    try {
      const rec = new SpeechRec();
      rec.lang = 'es-MX';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      interimTranscriptRef.current = '';

      rec.onresult = (e: any) => {
        let textoFinal = '';
        let textoInterim = '';

        for (let i = e.resultIndex; i < e.results.length; i++) {
          const trans = e.results[i][0]?.transcript || '';
          if (e.results[i].isFinal) {
            textoFinal += trans + ' ';
          } else {
            textoInterim += trans;
          }
        }

        if (textoFinal.trim()) {
          onResultRef.current?.(textoFinal.trim());
          interimTranscriptRef.current = '';
          setAudioLevel(75);
          setTimeout(() => setAudioLevel(20), 300);
        } else if (textoInterim.trim()) {
          interimTranscriptRef.current = textoInterim.trim();
          setAudioLevel(55);
        }
      };

      rec.onerror = (e: any) => {
        const error = e.error || e.message || 'desconocido';

        if (error === 'network') {
          toast.error('El dictado requiere conexión a internet en el navegador. Usa la app móvil para dictar sin conexión.', { duration: 5000 });
          detenerGrabacion();
          return;
        }

        if (error === 'not-allowed' || error === 'permission-denied') {
          toast.error('Permiso de micrófono denegado. Actívalo en la configuración del navegador.');
          detenerGrabacion();
          return;
        }

        if (error === 'no-speech') {
          // Silencio — no mostrar error, es normal
          return;
        }

        // Cualquier otro error
        toast.error(`Error de dictado: ${error}`);
        detenerGrabacion();
      };

      rec.onend = () => {
        // Si el usuario aún no detuvo el dictado manualmente, reconectar
        if (dictandoActivoRef.current && modoActualRef.current === 'dictado') {
          try {
            rec.start();
          } catch {
            // Ya iniciado o detenido
          }
        }
      };

      rec.start();
      speechRecognitionRef.current = rec;
      dictandoActivoRef.current = true;
      setDictando(true);
      setModoExtendido(false);
      setTiempoGrabacion(0);

      // Temporizador de visualización
      timerIntervalRef.current = setInterval(() => {
        setTiempoGrabacion((prev) => prev + 1);
      }, 1000);

      toast('🎙️ Dictado en vivo iniciado. Habla cerca del micrófono.', {
        icon: '🎤',
        duration: 3000
      });

      return true;
    } catch (err) {
      console.warn('No se pudo inicializar Web Speech API:', err);
      return false;
    }
  };

  // Iniciar grabación física con MediaRecorder (Sermón Extendido o fallback sin Web Speech)
  const iniciarGrabacionMediaRecorder = async (esExtendido: boolean) => {
    audioChunksRef.current = [];

    // 1. Solicitar acceso al micrófono
    let stream: MediaStream;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Tu navegador no permite captura de audio.');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      audioStreamRef.current = stream;
    } catch (err: any) {
      console.error('Error al acceder al micrófono:', err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        toast.error('Acceso al micrófono denegado. Permite el micrófono en tu navegador.');
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        toast.error('No se encontró ningún micrófono conectado.');
      } else {
        toast.error('No se pudo acceder al micrófono: ' + (err.message || 'Error'));
      }
      setDictando(false);
      setModoExtendido(false);
      return;
    }

    // 2. Iniciar vúmetro / analizador de nivel de audio
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioContextRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyserRef.current = analyser;

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        const monitorLevel = () => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
          }
          const avg = sum / dataArray.length;
          setAudioLevel(Math.min(100, Math.round((avg / 100) * 100)));
          animFrameRef.current = requestAnimationFrame(monitorLevel);
        };
        monitorLevel();
      }
    } catch (e) {
      console.warn('AudioContext no disponible para vúmetro:', e);
    }

    // 3. Iniciar MediaRecorder
    const mimeType = obtenerMimeTypeCompatible();
    let recorder: MediaRecorder;
    try {
      const options = mimeType ? { mimeType } : undefined;
      recorder = new MediaRecorder(stream, options);
      mediaRecorderRef.current = recorder;
    } catch (err: any) {
      console.error('Error al inicializar MediaRecorder:', err);
      toast.error('No se pudo iniciar el grabador de audio.');
      liberarRecursos();
      setDictando(false);
      setModoExtendido(false);
      return;
    }

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        audioChunksRef.current.push(e.data);
      }
    };

    recorder.onstop = async () => {
      const modo = modoActualRef.current;
      const chunks = audioChunksRef.current;

      liberarRecursos();

      // Si no hay datos grabados suficientes
      if (chunks.length === 0) {
        setDictando(false);
        setModoExtendido(false);
        onStopRef.current?.();
        return;
      }

      const audioBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });

      // Si el audio es extremadamente corto (< 0.8s) y no hay datos
      if (audioBlob.size < 1200) {
        setDictando(false);
        setModoExtendido(false);
        onStopRef.current?.();
        toast('Audio demasiado breve.', { icon: 'ℹ️' });
        return;
      }

      // Enviar a la API de transcripción con Gemini
      setTranscribiendo(true);
      if (modo === 'extendido') fijarExtendidoEstado('transcribiendo');
      const loadingToast = toast.loading(
        modo === 'extendido' ? 'Transcribiendo sermón con IA...' : 'Transcribiendo audio con IA...'
      );

      try {
        const base64Audio = await blobToBase64(audioBlob);

        const res = await fetch('/api/audio/transcribe', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            audio: base64Audio,
            mimeType: audioBlob.type || 'audio/webm',
            mode: modo,
            promptHint: promptHintRef.current
          })
        });

        const data = await res.json();

        if (!res.ok || data.error) {
          throw new Error(data.error || 'Error al transcribir el audio.');
        }

        const textoTranscrito = (data.text || '').trim();

        if (textoTranscrito.length > 0) {
          onResultRef.current?.(textoTranscrito);
          toast.success(
            modo === 'extendido' ? '¡Sermón transcrito e insertado!' : 'Dictado transcrito e insertado',
            { id: loadingToast }
          );
        } else {
          toast.dismiss(loadingToast);
          toast('No se detectaron palabras en la grabación.', { icon: 'ℹ️' });
        }
      } catch (err: any) {
        console.error('Error al transcribir audio con IA:', err);
        toast.error(err?.message || 'Error al transcribir audio.', { id: loadingToast });
      } finally {
        setTranscribiendo(false);
        setDictando(false);
        setModoExtendido(false);
        fijarExtendidoEstado('inactivo');
        onStopRef.current?.();
      }
    };

    // Iniciar captura en trozos cada 1 segundo para asegurar datos
    try {
      recorder.start(1000);
      dictandoActivoRef.current = true;
      setDictando(true);
      setModoExtendido(esExtendido);
      if (esExtendido) {
        fijarExtendidoEstado('grabando');
        setDetalleExtendido('Grabando en el navegador (en la app Android el audio se guarda en el teléfono).');
      }
      setTiempoGrabacion(0);

      // Iniciar temporizador
      timerIntervalRef.current = setInterval(() => {
        setTiempoGrabacion((prev) => prev + 1);
      }, 1000);

      toast(
        esExtendido
          ? '🎙️ Grabando sermón continuo... Pulsa Detener al finalizar.'
          : '🎙️ Grabador de audio iniciado.',
        { icon: '🎤', duration: 3000 }
      );
    } catch (err: any) {
      console.error('Error al ejecutar recorder.start:', err);
      toast.error('No se pudo iniciar la grabación de audio.');
      liberarRecursos();
      setDictando(false);
      setModoExtendido(false);
    }
  };

  const iniciarDictadoNativo = async (SpeechRecognition: any) => {
    const RESTART_DELAY_MS = 350;
    const LISTENING_POLL_MS = 250;
    const MAX_FAILED_RESTARTS = 3;
    // El plugin 9.0.0 no entrega a JS los errores posteriores a start().
    // Una sesión que muere enseguida y sin voz se cuenta como fallo.
    const MIN_HEALTHY_SESSION_MS = 2000;
    let sessionStartedAt = 0;
    let sessionHeard = false;
    let sessionIsRestart = false;
    const serviceUnavailableMessage = 'El servicio de reconocimiento de voz no está disponible en este dispositivo. Activa o instala un servicio de reconocimiento de voz en Android.';
    const permissionDeniedMessage = 'Permiso de micrófono denegado. Activa el permiso para LemWriter Local en los ajustes de Android.';

    const describeStartError = (error: any) => {
      const message = String(error?.message || error || '').toLowerCase();
      if (/permission|permiso|insufficient/.test(message)) return permissionDeniedMessage;
      if (/unavailable|not available|recognition service|no recognizer/.test(message)) return serviceUnavailableMessage;
      return 'No se pudo iniciar el dictado. Comprueba el permiso del micrófono y el servicio de reconocimiento de voz de Android.';
    };

    const detenerPorError = (message: string) => {
      liberarRecursos();
      setDictando(false);
      setReintentando(false);
      setModoExtendido(false);
      toast.error(message);
    };

    try {
      const availability = await SpeechRecognition.available();
      if (!availability.available) {
        toast.error(serviceUnavailableMessage);
        return;
      }

      const permission = await SpeechRecognition.requestPermissions();
      if (permission.speechRecognition !== 'granted') {
        toast.error(permissionDeniedMessage);
        setDictando(false);
        setReintentando(false);
        setModoExtendido(false);
        return;
      }

      await SpeechRecognition.removeAllListeners();
      activeNativeRef.current = true;
      dictandoActivoRef.current = true;
      nativeRestartFailuresRef.current = 0;
      setDictando(false);
      setReintentando(false);
      setModoExtendido(false);
      setAudioLevel(0);
      setTiempoGrabacion(0);

      let previousMatch = '';
      let startNativeSession: (isRestart: boolean) => Promise<boolean>;

      const scheduleRestart = () => {
        if (!activeNativeRef.current || nativeRestartPendingRef.current) return;

        nativeRestartPendingRef.current = true;
        nativeListeningRef.current = false;
        setDictando(false);
        setAudioLevel(0);
        setReintentando(true);

        nativeRestartTimeoutRef.current = setTimeout(() => {
          nativeRestartTimeoutRef.current = null;
          nativeRestartPendingRef.current = false;
          if (nativeStartInFlightRef.current) {
            scheduleRestart();
            return;
          }
          void startNativeSession(true);
        }, RESTART_DELAY_MS);
      };

      const handleSessionEnd = () => {
        if (!activeNativeRef.current || nativeRestartPendingRef.current) return;

        const healthy = sessionHeard || Date.now() - sessionStartedAt >= MIN_HEALTHY_SESSION_MS;
        if (healthy) nativeRestartFailuresRef.current = 0;
        else if (sessionIsRestart) nativeRestartFailuresRef.current += 1;

        if (nativeRestartFailuresRef.current >= MAX_FAILED_RESTARTS) {
          detenerPorError('El dictado se detuvo porque el reconocimiento de voz falla al arrancar. Revisa tu conexión y el servicio de voz de Android.');
          return;
        }
        scheduleRestart();
      };

      const handleRestartFailure = (error: any) => {
        nativeRestartFailuresRef.current += 1;
        console.warn(`Falló el reinicio ${nativeRestartFailuresRef.current}/${MAX_FAILED_RESTARTS} del dictado nativo:`, error);

        if (nativeRestartFailuresRef.current >= MAX_FAILED_RESTARTS) {
          detenerPorError(`El dictado se detuvo tras ${MAX_FAILED_RESTARTS} reinicios fallidos. ${describeStartError(error)}`);
          return;
        }

        scheduleRestart();
      };

      startNativeSession = async (isRestart: boolean) => {
        if (!activeNativeRef.current || nativeStartInFlightRef.current) return false;

        nativeStartInFlightRef.current = true;
        nativeRestartPendingRef.current = false;
        previousMatch = '';
        sessionHeard = false;
        sessionIsRestart = isRestart;
        sessionStartedAt = Date.now();
        try {
          await SpeechRecognition.start({ language: 'es-MX', partialResults: true, popup: false });
          if (!activeNativeRef.current) return false;

          const status = await SpeechRecognition.isListening();
          if (!status.listening) throw new Error('El servicio no confirmó que el micrófono esté escuchando.');
          if (!activeNativeRef.current) return false;

          nativeListeningRef.current = true;
          setDictando(true);
          setReintentando(false);
          setAudioLevel(0);
          return true;
        } catch (error) {
          if (!activeNativeRef.current) return false;
          nativeListeningRef.current = false;
          setDictando(false);
          setAudioLevel(0);

          if (isRestart) {
            handleRestartFailure(error);
          } else {
            detenerPorError(describeStartError(error));
          }
          return false;
        } finally {
          nativeStartInFlightRef.current = false;
        }
      };

      await SpeechRecognition.addListener('partialResults', (data: { matches: string[] }) => {
        if (!activeNativeRef.current) return;
        const currentMatch = data.matches?.[0] ?? '';
        if (currentMatch) sessionHeard = true;
        if (currentMatch && currentMatch !== previousMatch) {
          const delta = currentMatch.startsWith(previousMatch)
            ? currentMatch.slice(previousMatch.length).trim()
            : currentMatch.trim();
          if (delta) onResultRef.current?.(delta);
          previousMatch = currentMatch;
        }
      });

      await SpeechRecognition.addListener('listeningState', (data: { status: string }) => {
        if (!activeNativeRef.current) return;
        if (data.status === 'started') {
          sessionHeard = true;
          nativeListeningRef.current = true;
          setDictando(true);
          setReintentando(false);
          return;
        }

        if (data.status === 'stopped') {
          // previousMatch se conserva: el resultado final llega después.
          nativeListeningRef.current = false;
          setDictando(false);
          setAudioLevel(0);
          handleSessionEnd();
        }
      });

      const started = await startNativeSession(false);
      if (!started || !activeNativeRef.current) return;

      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = setInterval(() => {
        setTiempoGrabacion((previous) => previous + 1);
      }, 1000);

      nativeListenMonitorRef.current = setInterval(async () => {
        if (!activeNativeRef.current || nativeStartInFlightRef.current || nativeRestartPendingRef.current || nativeListeningCheckRef.current) return;

        nativeListeningCheckRef.current = true;
        try {
          const status = await SpeechRecognition.isListening();
          if (status.listening) {
            if (!nativeListeningRef.current) {
              nativeListeningRef.current = true;
              setDictando(true);
              setReintentando(false);
            }
          } else {
            handleSessionEnd();
          }
        } catch (error) {
          console.warn('No se pudo comprobar el estado del reconocimiento de voz:', error);
          handleSessionEnd();
        } finally {
          nativeListeningCheckRef.current = false;
        }
      }, LISTENING_POLL_MS);

      toast('🎙️ Dictado en vivo iniciado. Habla cerca del micrófono.', {
        icon: '🎤',
        duration: 3000
      });
    } catch (error) {
      console.error('Error al preparar el dictado nativo:', error);
      detenerPorError(describeStartError(error));
    }
  };

  // ── Extendido nativo (etapa 2): grabar guardando + TinyASR al detener ─────

  const transcribirGrabacion = async (
    grabacion: Grabacion,
    opciones: { retranscripcion?: boolean } = {},
  ) => {
    if (transcribiendoIdRef.current) return;
    const retranscripcion = opciones.retranscripcion === true && grabacion.estado === 'transcrita';
    if (!puedeTranscribir(grabacion) && !retranscripcion && grabacion.estado !== 'transcribiendo') return;
    // Texto anterior: si la re-transcripción falla o se cancela, se conserva.
    const textoAnterior = retranscripcion ? grabacion.texto : undefined;
    const insertadaAnterior = retranscripcion ? grabacion.insertada : undefined;
    transcribiendoIdRef.current = grabacion.id;
    const abort = new AbortController();
    abortTranscripcionRef.current = abort;
    modoActualRef.current = 'extendido';
    setModoExtendido(true);
    setDictando(false);
    setTranscribiendo(true);
    fijarExtendidoEstado('transcribiendo');
    setProgresoTranscripcion(null);
    setDetalleExtendido(
      retranscripcion
        ? 'Volviendo a transcribir en el teléfono… el texto anterior se conserva si algo falla.'
        : 'Preparando la transcripción en el teléfono…',
    );
    let g = await persistirGrabacion(
      cambiarEstado(
        retranscripcion ? grabacion : { ...grabacion, estado: 'pendiente' },
        'transcribiendo',
        { error: undefined },
      ),
    );
    try {
      const audio = await leerAudioGrabacion(g);
      if (abort.signal.aborted) throw new TranscripcionCancelada();
      setDetalleExtendido('Decodificando el audio guardado…');
      let pcm: Float32Array;
      try {
        pcm = await decodificarAMono16k(audio);
      } catch {
        throw new Error(
          'No se pudo decodificar este audio: el formato o contenedor no es compatible con este dispositivo. La copia archivada se conserva; puedes borrarla desde «Grabaciones guardadas».',
        );
      }
      const resultado = await transcribirConTinyAsr(pcm, {
        senal: abort.signal,
        alProgreso: (p) => {
          setDetalleExtendido(p.detalle);
          setProgresoTranscripcion(p.fraccion);
        },
      });
      const duracionSeg = Math.round((pcm.length / 16000) * 10) / 10;
      if (!resultado.texto.trim()) {
        // Sin palabras: en una re-transcripción no se pierde el texto previo.
        g = cambiarEstado(g, 'transcrita', {
          texto: textoAnterior,
          insertada: insertadaAnterior,
          duracionSeg: g.duracionSeg || duracionSeg,
          error: undefined,
        });
        toast('No se detectaron palabras en el audio. El audio sigue guardado.', { icon: 'ℹ️' });
      } else if (retranscripcion) {
        // Texto nuevo guardado, SIN insertar automáticamente: Lem decide
        // con «Insertar texto» (insertada=false refleja que aún no entró).
        g = cambiarEstado(g, 'transcrita', {
          texto: resultado.texto,
          insertada: false,
          duracionSeg: g.duracionSeg || duracionSeg,
          error: undefined,
        });
        toast.success('Re-transcripción terminada. Pulsa «Insertar texto» para poner el texto nuevo en el editor.');
      } else {
        g = cambiarEstado(g, 'transcrita', {
          texto: resultado.texto,
          insertada: false,
          duracionSeg: g.duracionSeg || duracionSeg,
          error: undefined,
        });
        const texto = textoPendienteDeInsertar(g);
        if (texto) {
          onResultRef.current?.(texto);
          g = { ...g, insertada: true };
          toast.success('¡Sermón transcrito e insertado! El audio sigue guardado.');
        }
      }
      await persistirGrabacion(g);
      fijarExtendidoEstado('inactivo');
      setModoExtendido(false);
      setDetalleExtendido('');
      onStopRef.current?.();
    } catch (err: any) {
      if (err instanceof TranscripcionCancelada || abort.signal.aborted) {
        await persistirGrabacion(
          retranscripcion
            ? cambiarEstado(g, 'transcrita', { texto: textoAnterior, insertada: insertadaAnterior, error: undefined })
            : cambiarEstado(g, 'pendiente', { error: undefined }),
        );
        fijarExtendidoEstado('inactivo');
        setModoExtendido(false);
        setDetalleExtendido(
          retranscripcion
            ? 'Re-transcripción cancelada. Se conserva el texto anterior y el audio.'
            : 'Transcripción cancelada. El audio quedó guardado para reintentar.',
        );
        toast('Transcripción cancelada. El audio quedó guardado.', { icon: 'ℹ️' });
      } else {
        const mensaje = err?.message || 'Error al transcribir la grabación.';
        if (retranscripcion) {
          await persistirGrabacion(
            cambiarEstado(g, 'transcrita', { texto: textoAnterior, insertada: insertadaAnterior, error: undefined }),
          );
          fijarExtendidoEstado('error');
          setDetalleExtendido(`La re-transcripción falló: ${mensaje} Se conserva el texto anterior y el audio.`);
          toast.error('La re-transcripción falló. Se conserva el texto anterior.');
        } else {
          await persistirGrabacion(cambiarEstado(g, 'error', { error: mensaje }));
          fijarExtendidoEstado('error');
          setDetalleExtendido(`La transcripción falló: ${mensaje} El audio quedó guardado; puedes reintentar.`);
          toast.error('La transcripción falló. El audio quedó guardado para reintentar.');
        }
      }
    } finally {
      transcribiendoIdRef.current = null;
      abortTranscripcionRef.current = null;
      setTranscribiendo(false);
      setProgresoTranscripcion(null);
      if (finalizandoRef.current === grabacion.id) finalizandoRef.current = null;
    }
  };

  const finalizarGrabacionYTranscribir = async (duracionSeg?: number, bytes?: number) => {
    const actual = grabacionActualRef.current;
    if (!actual || finalizandoRef.current === actual.id) return;
    finalizandoRef.current = actual.id;
    detenerTimerExtendido();
    setDictando(false);
    const pendiente = cambiarEstado(
      { ...actual, estado: actual.estado === 'pausada' ? 'pausada' : 'grabando' },
      'pendiente',
      {
        duracionSeg: duracionSeg ?? actual.duracionSeg,
        bytes: bytes ?? actual.bytes,
        error: undefined,
      },
    );
    grabacionActualRef.current = pendiente;
    await persistirGrabacion(pendiente);
    await transcribirGrabacion(pendiente);
  };

  const iniciarExtendidoNativo = async () => {
    try {
      const { GrabadorExtendido } = await import('../lib/grabadorNativo');
      const permisos = await GrabadorExtendido.solicitarPermisos();
      if (permisos.microfono !== 'granted') {
        toast.error('Permiso de micrófono denegado. Activa el permiso para LemWriter Local en los ajustes de Android.');
        return;
      }
      if (permisos.notificaciones === 'denied') {
        toast('Sin permiso de notificaciones la grabación con pantalla apagada puede cortarse.', { icon: '⚠️', duration: 5000 });
      }
      await asegurarCarpetaGrabaciones();
      const ahora = new Date();
      let id = nuevoIdGrabacion(ahora);
      if (grabaciones.some((g) => g.id === id)) id = `${id}-${ahora.getMilliseconds()}`;
      const grabacion = crearGrabacion(id, ahora, promptHintRef.current);
      const uri = await uriAbsolutaGrabacion(grabacion.archivo);
      const ruta = uri.replace(/^file:\/\//, '');
      await persistirGrabacion(grabacion);
      grabacionActualRef.current = grabacion;
      modoActualRef.current = 'extendido';
      const resultado = await GrabadorExtendido.iniciar({ ruta: decodeURIComponent(ruta) });
      if (resultado.estado !== 'grabando') throw new Error(resultado.mensaje || 'El grabador no confirmó que esté grabando.');
      setModoExtendido(true);
      setDictando(true);
      fijarExtendidoEstado('grabando');
      setTiempoGrabacion(0);
      setDetalleExtendido('Grabando y guardando el audio en el teléfono. Puedes apagar la pantalla.');
      iniciarTimerExtendido();
      toast('🎙️ Grabando sermón. El audio se guarda en el teléfono.', { icon: '🎤', duration: 3000 });
    } catch (err: any) {
      console.error('Error al iniciar Extendido nativo:', err);
      const actual = grabacionActualRef.current;
      if (actual && actual.estado === 'grabando') {
        await persistirGrabacion(cambiarEstado(actual, 'error', { error: err?.message || 'No se pudo iniciar la grabación.' }));
      }
      fijarExtendidoEstado('error');
      setDictando(false);
      setModoExtendido(true);
      setDetalleExtendido(`No se pudo iniciar la grabación: ${err?.message || err}`);
      toast.error('No se pudo iniciar la grabación extendida.');
    }
  };

  const pausarExtendido = async () => {
    if (!Capacitor.isNativePlatform()) {
      toast('Pausar solo está disponible en la app Android.', { icon: 'ℹ️' });
      return;
    }
    if (extendidoEstadoRef.current !== 'grabando') return;
    try {
      const { GrabadorExtendido } = await import('../lib/grabadorNativo');
      const r = await GrabadorExtendido.pausar();
      setDictando(false);
      fijarExtendidoEstado('pausado');
      setTiempoGrabacion(Math.floor(r.duracionSeg));
      setDetalleExtendido('Grabación en pausa. El audio grabado ya está guardado.');
      const actual = grabacionActualRef.current;
      if (actual) await persistirGrabacion(cambiarEstado(actual, 'pausada', { duracionSeg: r.duracionSeg }));
    } catch (err: any) {
      toast.error(err?.message || 'No se pudo pausar la grabación.');
    }
  };

  const reanudarExtendido = async () => {
    if (!Capacitor.isNativePlatform() || extendidoEstadoRef.current !== 'pausado') return;
    try {
      const { GrabadorExtendido } = await import('../lib/grabadorNativo');
      const r = await GrabadorExtendido.reanudar();
      setDictando(true);
      fijarExtendidoEstado('grabando');
      setTiempoGrabacion(Math.floor(r.duracionSeg));
      setDetalleExtendido('Grabando y guardando el audio en el teléfono. Puedes apagar la pantalla.');
      iniciarTimerExtendido();
      const actual = grabacionActualRef.current;
      if (actual) await persistirGrabacion(cambiarEstado(actual, 'grabando', { duracionSeg: r.duracionSeg }));
    } catch (err: any) {
      toast.error(err?.message || 'No se pudo reanudar la grabación.');
    }
  };

  const detenerExtendido = async () => {
    if (!Capacitor.isNativePlatform()) return;
    if (extendidoEstadoRef.current !== 'grabando' && extendidoEstadoRef.current !== 'pausado') return;
    try {
      const { GrabadorExtendido } = await import('../lib/grabadorNativo');
      const r = await GrabadorExtendido.detener();
      setTiempoGrabacion(Math.floor(r.duracionSeg));
      await finalizarGrabacionYTranscribir(r.duracionSeg, r.bytes);
    } catch (err: any) {
      // El archivo ADTS sigue legible aunque detener falle: queda pendiente.
      toast.error(err?.message || 'Hubo un problema al detener; el audio guardado se conserva.');
      await finalizarGrabacionYTranscribir();
    }
  };

  const cancelarTranscripcion = () => {
    abortTranscripcionRef.current?.abort();
  };

  const reintentarGrabacion = (id: string) => {
    const g = grabaciones.find((x) => x.id === id);
    if (g && puedeTranscribir(g)) void transcribirGrabacion(g);
  };

  const volverATranscribirGrabacion = (id: string) => {
    const g = grabaciones.find((x) => x.id === id);
    if (g && puedeVolverATranscribir(g)) return transcribirGrabacion(g, { retranscripcion: true });
  };

  /**
   * Subir un audio grabado previamente (MP3/M4A/WAV/OGG): se copia a
   * Grabaciones sin modificar el original y se transcribe igual que una
   * grabación de Extendido. Funciona en la APK y en web (TinyASR local).
   */
  const subirAudioYTranscribir = async (archivo: File) => {
    if (transcribiendoIdRef.current || extendidoEstadoRef.current === 'grabando' || extendidoEstadoRef.current === 'pausado') {
      toast.error('Termina la grabación o transcripción en curso antes de subir un audio.');
      return;
    }
    const extension = extensionAudioSubido(archivo.name, archivo.type);
    if (!extension) {
      toast.error('Formato no válido: sube un audio MP3, M4A, WAV u OGG.');
      setDetalleExtendido('Formato no válido: sube un audio MP3, M4A, WAV u OGG.');
      return;
    }
    if (archivo.size === 0) {
      toast.error('Ese archivo está vacío.');
      return;
    }
    modoActualRef.current = 'extendido';
    setModoExtendido(true);
    setTranscribiendo(true);
    fijarExtendidoEstado('transcribiendo');
    setProgresoTranscripcion(0);
    setDetalleExtendido(`Copiando «${archivo.name}» a Grabaciones (el original no se modifica)…`);
    try {
      const ahora = new Date();
      let id = nuevoIdGrabacion(ahora).replace('grabacion-', 'audio-');
      if (grabaciones.some((g) => g.id === id)) id = `${id}-${ahora.getMilliseconds()}`;
      const grabacion = crearGrabacionSubida(id, ahora, archivo.name, extension, archivo.size, promptHintRef.current);
      await guardarAudioSubido(grabacion, archivo, (fraccion) => setProgresoTranscripcion(fraccion));
      await persistirGrabacion(grabacion);
      setTranscribiendo(false);
      await transcribirGrabacion(grabacion);
    } catch (err: any) {
      console.error('Error al subir el audio:', err);
      fijarExtendidoEstado('error');
      setTranscribiendo(false);
      setProgresoTranscripcion(null);
      setDetalleExtendido(`No se pudo copiar el audio: ${err?.message || err}. El archivo original no se modificó.`);
      toast.error('No se pudo copiar el audio subido.');
    }
  };

  const insertarTextoGrabacion = async (id: string) => {
    const g = grabaciones.find((x) => x.id === id);
    if (!g) return;
    const texto = textoPendienteDeInsertar(g);
    if (!texto) return;
    onResultRef.current?.(texto);
    await persistirGrabacion({ ...g, insertada: true });
    toast.success('Texto insertado en el editor.');
  };

  const borrarGrabacion = async (id: string) => {
    const g = grabaciones.find((x) => x.id === id);
    if (!g) return;
    if (grabacionActualRef.current?.id === id && (extendidoEstadoRef.current === 'grabando' || extendidoEstadoRef.current === 'pausado')) {
      toast.error('Detén la grabación antes de borrarla.');
      return;
    }
    await borrarGrabacionFs(g);
    setGrabaciones((prev) => prev.filter((x) => x.id !== id));
    toast.success('Grabación borrada del teléfono.');
  };

  // Al abrir (solo APK): lista de grabaciones, reconciliación y escucha de
  // acciones de la notificación (pausar/reanudar/detener con pantalla apagada).
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      // En web no hay grabador nativo, pero sí grabaciones archivadas
      // (audios subidos) que deben listarse para reintentar/insertar/borrar.
      let canceladoWeb = false;
      listarGrabaciones()
        .then(async (lista) => {
          if (canceladoWeb) return;
          const reconciliadas: Grabacion[] = [];
          for (const g of lista) {
            const r = reconciliarAlAbrir(g, false);
            if (r.estado !== g.estado) await guardarMetadatos(r).catch(() => {});
            reconciliadas.push(r);
          }
          if (!canceladoWeb) fusionarGrabacionesCargadas(reconciliadas);
        })
        .catch(() => {});
      return () => {
        canceladoWeb = true;
      };
    }
    let handle: { remove: () => Promise<void> } | null = null;
    let cancelado = false;
    (async () => {
      try {
        const { GrabadorExtendido } = await import('../lib/grabadorNativo');
        handle = await GrabadorExtendido.addListener('estadoGrabacion', (datos) => {
          if (datos.estado === 'pausado' && extendidoEstadoRef.current === 'grabando') {
            setDictando(false);
            fijarExtendidoEstado('pausado');
            setTiempoGrabacion(Math.floor(datos.duracionSeg));
            setDetalleExtendido('Grabación en pausa (desde la notificación).');
            const actual = grabacionActualRef.current;
            if (actual) void persistirGrabacion(cambiarEstado(actual, 'pausada', { duracionSeg: datos.duracionSeg }));
          } else if (datos.estado === 'grabando' && extendidoEstadoRef.current === 'pausado') {
            setDictando(true);
            fijarExtendidoEstado('grabando');
            setTiempoGrabacion(Math.floor(datos.duracionSeg));
            iniciarTimerExtendido();
            const actual = grabacionActualRef.current;
            if (actual) void persistirGrabacion(cambiarEstado(actual, 'grabando', { duracionSeg: datos.duracionSeg }));
          } else if (datos.estado === 'detenida') {
            void finalizarGrabacionYTranscribir(datos.duracionSeg, datos.bytes);
          } else if (datos.estado === 'error') {
            setDictando(false);
            fijarExtendidoEstado('error');
            setDetalleExtendido(`La grabación se detuvo con un error: ${datos.mensaje || 'desconocido'}. El audio guardado se conserva.`);
            void finalizarGrabacionYTranscribir(datos.duracionSeg, datos.bytes);
          }
        });
        const [lista, estadoNativo] = await Promise.all([
          listarGrabaciones(),
          GrabadorExtendido.estado().catch(() => null),
        ]);
        if (cancelado) return;
        const grabandoAhora = estadoNativo?.estado === 'grabando' || estadoNativo?.estado === 'pausado';
        const reconciliadas: Grabacion[] = [];
        for (const g of lista) {
          const esActual = grabandoAhora && (g.estado === 'grabando' || g.estado === 'pausada');
          const r = reconciliarAlAbrir(g, esActual);
          if (r.estado !== g.estado) await guardarMetadatos(r).catch(() => {});
          reconciliadas.push(r);
          if (esActual && !grabacionActualRef.current) {
            grabacionActualRef.current = r;
            modoActualRef.current = 'extendido';
            setModoExtendido(true);
            setDictando(estadoNativo?.estado === 'grabando');
            fijarExtendidoEstado(estadoNativo?.estado === 'grabando' ? 'grabando' : 'pausado');
            setTiempoGrabacion(Math.floor(estadoNativo?.duracionSeg ?? r.duracionSeg));
            setDetalleExtendido('Grabación en curso recuperada.');
            iniciarTimerExtendido();
          }
        }
        fusionarGrabacionesCargadas(reconciliadas);
      } catch (e) {
        console.warn('No se pudieron cargar las grabaciones guardadas:', e);
      }
    })();
    return () => {
      cancelado = true;
      handle?.remove().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Iniciar grabación general
  const iniciarGrabacion = async (esExtendido: boolean) => {
    console.log('[LemWriter] isNativePlatform:', Capacitor.isNativePlatform());
    console.log('[LemWriter] platform:', Capacitor.getPlatform());
    modoActualRef.current = esExtendido ? 'extendido' : 'dictado';

    // ── 1. Manejo nativo para Capacitor (Android APK) ─────────────────────────
    if (Capacitor.isNativePlatform()) {
      if (esExtendido) {
        await iniciarExtendidoNativo();
        return;
      }
      try {
        const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
        await iniciarDictadoNativo(SpeechRecognition);
        return;
      } catch (err: any) {
        console.error('Error al inicializar SpeechRecognition nativo:', err);
        toast.error('Error al iniciar dictado nativo');
        setDictando(false);
        setModoExtendido(false);
        return;
      }
    }

    // ── 2. Modo Dictado en Web (Web Speech API en vivo y directo) ─────────────
    if (!esExtendido) {
      const iniciado = iniciarWebSpeechDictado();
      if (iniciado) {
        return; // Éxito con Web Speech API directa
      }
      // Si el navegador no soporta Web Speech API (ej. Firefox), continúa abajo con fallback MediaRecorder
    }

    // ── 3. Modo Extendido en Web (o Fallback sin Web Speech API) ─────────────
    await iniciarGrabacionMediaRecorder(esExtendido);
  };

  // Detener la grabación activa
  const detenerGrabacion = () => {
    dictandoActivoRef.current = false;

    // En Capacitor Android
    if (Capacitor.isNativePlatform()) {
      if (extendidoEstadoRef.current === 'grabando' || extendidoEstadoRef.current === 'pausado') {
        void detenerExtendido();
        return;
      }
      if (extendidoEstadoRef.current === 'transcribiendo') {
        cancelarTranscripcion();
        return;
      }
      activeNativeRef.current = false;
      liberarRecursos();
      setDictando(false);
      setReintentando(false);
      setModoExtendido(false);
      onStopRef.current?.();
      toast.success('Dictado completado');
      return;
    }

    // En Web: Si estábamos en modo Dictado directo con Web Speech API
    if (modoActualRef.current === 'dictado' && speechRecognitionRef.current) {
      // Si había algún fragmento parcial pendiente, insertarlo antes de cerrar
      if (interimTranscriptRef.current.trim()) {
        onResultRef.current?.(interimTranscriptRef.current.trim());
        interimTranscriptRef.current = '';
      }

      liberarRecursos();
      setDictando(false);
      setModoExtendido(false);
      onStopRef.current?.();
      toast.success('Dictado completado');
      return;
    }

    // En Web: Si estábamos grabando audio continuo con MediaRecorder (Modo Extendido)
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        liberarRecursos();
        setDictando(false);
        setModoExtendido(false);
      }
    } else {
      liberarRecursos();
      setDictando(false);
      setModoExtendido(false);
    }
  };

  const toggleDictado = () => {
    if (extendidoEstadoRef.current !== 'inactivo' && extendidoEstadoRef.current !== 'error') return;
    if (dictando || (activeNativeRef.current && modoActualRef.current === 'dictado')) {
      detenerGrabacion();
      return;
    }
    iniciarGrabacion(false);
  };

  const toggleExtendido = () => {
    if (extendidoEstadoRef.current === 'grabando' || extendidoEstadoRef.current === 'pausado') {
      void detenerExtendido();
      return;
    }
    if (extendidoEstadoRef.current === 'transcribiendo') return;
    if (dictando || (activeNativeRef.current && modoActualRef.current === 'dictado')) {
      detenerGrabacion();
      return;
    }
    iniciarGrabacion(true);
  };

  return {
    dictando,
    reintentando,
    modoExtendido,
    transcribiendo,
    tiempoGrabacion,
    audioLevel,
    toggleDictado,
    toggleExtendido,
    detenerTodo: detenerGrabacion,
    extendidoEstado,
    progresoTranscripcion,
    detalleExtendido,
    grabaciones,
    pausarExtendido,
    reanudarExtendido,
    detenerExtendido,
    cancelarTranscripcion,
    reintentarGrabacion,
    volverATranscribirGrabacion,
    subirAudioYTranscribir,
    insertarTextoGrabacion,
    borrarGrabacion
  };
}

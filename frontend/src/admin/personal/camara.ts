/** Lector de QR del navegador (`BarcodeDetector`), sin dependencias: si falta, basta escribir el código. */
interface DetectorQr {
  detect(fuente: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface FabricaDetector {
  new (opciones: { formats: string[] }): DetectorQr;
}

export function hayLectorQr(): boolean {
  return typeof (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function';
}

/**
 * El QR del aparato lleva el código tal cual (`XXXX-XXXX`), nunca una URL (decisión de la maestra, T-3.29
 * lo dibuja así). Sólo vale un texto que, sin espacios alrededor, sea exactamente el código (con o sin guion,
 * en cualquier caja); cualquier otro QR (una URL, el de una mesa) se ignora.
 */
export function codigoDeQr(texto: string): string | null {
  const limpio = texto.trim();
  return /^[2-9A-HJ-NP-Z]{4}-?[2-9A-HJ-NP-Z]{4}$/i.test(limpio) ? limpio : null;
}

/** Por qué no se pudo usar la cámara (AC-43.20). «Sin lector» se sabe antes, con `hayLectorQr`. */
export type MotivoSinCamara = 'sin-lector' | 'denegado' | 'sin-camara' | 'ocupada' | 'otro';

const nombreDe = (error: unknown) => (error as { name?: unknown } | null)?.name;

function motivoDe(error: unknown): MotivoSinCamara {
  const nombre = nombreDe(error);
  // `SecurityError` es la forma antigua de la misma negativa; `Permissions-Policy` también llega como `NotAllowedError`.
  if (nombre === 'NotAllowedError' || nombre === 'SecurityError') return 'denegado';
  if (nombre === 'NotFoundError' || nombre === 'OverconstrainedError') return 'sin-camara';
  // Hay cámara y permiso, pero el sistema no la entrega: la tiene otra aplicación.
  if (nombre === 'NotReadableError') return 'ocupada';
  return 'otro';
}

export interface Lectura {
  detener(): void;
}

/**
 * Enciende la cámara trasera sobre `video` y llama a `alLeer` con el primer código válido que lea.
 * Devuelve **de inmediato** el control: `detener()` vale aunque el navegador aún no haya abierto la cámara
 * (el permiso puede tardar segundos). Tras `detener()` no se vuelve a llamar a `alLeer` ni a `alFallar`, y
 * una cámara que abre tarde se apaga sola. `alFallar` dice el motivo si no hay permiso, cámara o detector.
 */
export function iniciarLectura(
  video: HTMLVideoElement,
  alLeer: (codigo: string) => void,
  alFallar: (motivo: MotivoSinCamara) => void,
): Lectura {
  let activa = true;
  let flujo: MediaStream | null = null;
  const detener = () => {
    activa = false;
    flujo?.getTracks().forEach((t) => t.stop());
    flujo = null;
    video.srcObject = null;
  };
  void (async () => {
    let abierto: MediaStream;
    try {
      abierto = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch (error) {
      if (activa) {
        detener();
        alFallar(motivoDe(error));
      }
      return;
    }
    if (!activa) {
      abierto.getTracks().forEach((t) => t.stop());
      return;
    }
    flujo = abierto;
    try {
      video.srcObject = abierto;
      await video.play().catch(() => undefined);
      if (!activa) return;
      const Detector = (globalThis as unknown as { BarcodeDetector: FabricaDetector }).BarcodeDetector;
      const detector = new Detector({ formats: ['qr_code'] });
      while (activa) {
        try {
          const hallados = await detector.detect(video);
          if (!activa) return;
          for (const h of hallados) {
            const codigo = codigoDeQr(h.rawValue);
            if (codigo) {
              detener();
              alLeer(codigo);
              return;
            }
          }
        } catch (error) {
          // Android sin el servicio de lectura: `BarcodeDetector` existe y ningún `detect` va a servir nunca.
          if (activa && nombreDe(error) === 'NotSupportedError') {
            detener();
            alFallar('sin-lector');
            return;
          }
          /* un cuadro que no se pudo leer no es un fallo */
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch {
      if (activa) {
        detener();
        alFallar('otro');
      }
    }
  })();
  return { detener };
}

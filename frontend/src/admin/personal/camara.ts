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

/** Saca el código `XXXX-XXXX` de lo que lee el QR (el texto crudo o una URL que lo lleve). */
export function codigoDeQr(texto: string): string | null {
  const m = /[2-9A-HJ-NP-Z]{4}-?[2-9A-HJ-NP-Z]{4}/i.exec(texto.trim());
  return m ? m[0] : null;
}

export interface Lectura {
  detener(): void;
}

/**
 * Enciende la cámara trasera sobre `video` y llama a `alLeer` con el primer código que reconozca.
 * `alFallar` si no hay permiso o cámara. `detener()` apaga todas las pistas; es idempotente.
 */
export async function iniciarLectura(
  video: HTMLVideoElement,
  alLeer: (codigo: string) => void,
  alFallar: () => void,
): Promise<Lectura> {
  let activa = true;
  let flujo: MediaStream | null = null;
  const apagar = () => {
    activa = false;
    flujo?.getTracks().forEach((t) => t.stop());
    flujo = null;
    video.srcObject = null;
  };
  try {
    flujo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    if (!activa) {
      apagar();
      return { detener: apagar };
    }
    video.srcObject = flujo;
    await video.play().catch(() => undefined);
    const Detector = (globalThis as unknown as { BarcodeDetector: FabricaDetector }).BarcodeDetector;
    const detector = new Detector({ formats: ['qr_code'] });
    const ciclo = async () => {
      while (activa) {
        try {
          const hallados = await detector.detect(video);
          for (const h of hallados) {
            const codigo = codigoDeQr(h.rawValue);
            if (codigo && activa) {
              apagar();
              alLeer(codigo);
              return;
            }
          }
        } catch {
          /* un cuadro que no se pudo leer no es un fallo */
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    };
    void ciclo();
  } catch {
    apagar();
    alFallar();
  }
  return { detener: apagar };
}

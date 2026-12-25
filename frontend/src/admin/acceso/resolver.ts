/**
 * Que el panel no espere a Google para abrir (T-4.42, ADR-023 §8).
 *
 * En teléfonos y en Safari el SDK carga el código de Google (dos archivos y un iframe) **antes** de leer la sesión
 * guardada: si Google tarda, falla o renombra algo, el dueño se queda 30 s sin panel aunque ya estuviera dentro. Esa
 * carga adelantada existe por algo: `window.open` sólo abre dentro del toque, y sin ella iPhone bloquea la ventana de
 * Google. Así que no se quita, se cambia de sitio: la sesión se lee primero y Google se prepara después, en segundo
 * plano (`preparar`); mientras no termina, el botón de Google espera, con un plazo, y el enlace del correo ya sirve.
 *
 * Lo demás no cambia: el SDK sigue teniendo este `resolver` desde el arranque, así que el regreso por redirección se
 * atiende como siempre (sólo si esta pestaña salió a una).
 *
 * Se apoya en dos nombres internos del SDK (`_shouldInitProactively` e `_initialize`). `resolver.test.ts` los comprueba
 * contra el SDK instalado; si un día cambian, el panel vuelve a esperar a Google como antes: nadie se queda fuera.
 */

interface ResolverInterno {
  readonly _shouldInitProactively?: boolean;
  _initialize?(auth: unknown): Promise<unknown>;
}

export interface ResolverSinEspera<R> {
  resolver: R;
  /**
   * Carga lo de Google si este navegador lo necesita antes del toque. Termina siempre, a más tardar en `plazoMs`: `false`
   * si Google falló o no contestó.
   */
  preparar(auth: unknown, plazoMs: number): Promise<boolean>;
}

export function resolverSinEspera<R>(delSdk: R): ResolverSinEspera<R> {
  // El SDK publica una clase con un tipo opaco. Si dejara de serlo, se usa tal cual.
  if (typeof delSdk !== 'function') return { resolver: delSdk, preparar: async () => true };
  const Base = delSdk as unknown as new () => ResolverInterno;
  let creado: { instancia: ResolverInterno; antesDelToque: boolean } | null = null;

  class SinEspera extends Base {
    constructor() {
      super();
      creado = { instancia: this, antesDelToque: super._shouldInitProactively === true };
    }
    override get _shouldInitProactively() {
      return false;
    }
  }

  return {
    resolver: SinEspera as unknown as R,
    async preparar(auth, plazoMs) {
      if (!creado?.antesDelToque) return true;
      let reloj: ReturnType<typeof setTimeout> | undefined;
      // El SDK no pone plazo a todo: si el archivo de Google llega y nunca avisa que cargó, espera para siempre.
      const plazo = new Promise<boolean>((vencer) => (reloj = setTimeout(() => vencer(false), plazoMs)));
      try {
        return await Promise.race([Promise.resolve(creado.instancia._initialize?.(auth)).then(() => true), plazo]);
      } catch {
        return false; // queda el enlace del correo; el SDK vuelve a intentarlo al tocar el botón
      } finally {
        clearTimeout(reloj);
      }
    },
  };
}

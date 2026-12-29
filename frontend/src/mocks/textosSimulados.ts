import type { TrozoTexto } from '../compartido/textos/TextoLegal';
import { crearTextosDelComensal, crearAlmacenAviso, type RespuestaTextos } from '../comensal/textos/textosDelComensal';

const trozo = (texto: string, resto: Partial<TrozoTexto> = {}): TrozoTexto => ({ texto, negrita: false, enlace: null, ...resto });

/** Lo que contesta `GET /p/textos` publicado. Las frases son inventadas a propósito: las de verdad viven en `docs/legal/`. */
export const TEXTOS_PUBLICADOS: RespuestaTextos = {
  publicados: true,
  en_revision: false,
  aviso: {
    version: 3,
    bloques: [
      { tipo: 'titulo', nivel: 1, trozos: [trozo('Nombre del archivo, que nadie ve')] },
      { tipo: 'parrafo', trozos: [trozo('Aviso de prueba', { negrita: true })] },
      { tipo: 'parrafo', trozos: [trozo('Primer párrafo de prueba.')] },
      { tipo: 'parrafo', trozos: [trozo('Último párrafo de prueba.')] },
    ],
  },
  al_unirse: [trozo('Renglones de prueba con sus '), trozo('condiciones', { enlace: '/terminos#comensal' }), trozo(' y quién lo ve.')],
  bajo_la_nota: [trozo('Frase de prueba bajo la nota.')],
};

export const SIN_TEXTOS: RespuestaTextos = { publicados: false, en_revision: false, aviso: null, al_unirse: null, bajo_la_nota: null };

/**
 * Los textos de un teléfono, con el servidor a mano: cada petición espera a `contestar`, o recibe en el acto lo que diga
 * `respuesta`. `visto`, la versión que este teléfono ya enseñó.
 */
export function crearTextosSimulados({ respuesta, visto = null }: { respuesta?: RespuestaTextos; visto?: number | null } = {}) {
  let guardado = visto === null ? null : String(visto);
  const esperando: { resolver: (r: RespuestaTextos) => void; rechazar: (e: unknown) => void }[] = [];
  let peticiones = 0;
  const textos = crearTextosDelComensal({
    almacen: crearAlmacenAviso(() => ({ getItem: () => guardado, setItem: (_clave, valor) => void (guardado = valor) })),
    pedir: () => {
      peticiones += 1;
      return respuesta ? Promise.resolve(respuesta) : new Promise((resolver, rechazar) => esperando.push({ resolver, rechazar }));
    },
  });
  return {
    textos,
    peticiones: () => peticiones,
    guardado: () => guardado,
    /** A la petición en camino: la respuesta, o el error con que falla. */
    contestar(r: RespuestaTextos | Error) {
      const una = esperando.shift();
      if (!una) throw new Error('Nadie ha pedido los textos.');
      if (r instanceof Error) una.rechazar(r);
      else una.resolver(r);
    },
  };
}

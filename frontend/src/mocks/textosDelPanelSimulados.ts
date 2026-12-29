import { validador } from '../admin/gestion/utilesContrato';
import { crearTextosDelPanel, type RespuestaTextos } from '../admin/textos/textosDelPanel';
import type { Aceptacion, AvisoDeTextos, AvisosDeTextos } from '../admin/textos/servicioAvisos';
import { TERMINOS_CAMBIARON } from '../admin/textos/useTerminosVistos';
import type { TrozoTexto } from '../compartido/textos/TextoLegal';

/**
 * Los textos legales del panel (T-4.117). Las frases son inventadas a propósito: las de verdad viven en `docs/legal/`.
 * Como ésas, la que pide aceptar **no dice qué versión es**: con otra versión se ve igual. Sólo para pruebas.
 */
const trozo = (texto: string, resto: Partial<TrozoTexto> = {}): TrozoTexto => ({ texto, negrita: false, enlace: null, ...resto });

function cumple<T>(esquema: string, valor: T): T {
  const r = validador(esquema)(valor);
  if (!r.valido) throw new Error(`El simulado responde fuera del contrato (${esquema}): ${r.errores}`);
  return valor;
}

export const textosPublicados = (version = 1, frase = 'Frase de prueba'): RespuestaTextos =>
  cumple('TextosDueno', {
    publicados: true,
    en_revision: false,
    aviso: {
      version: 1,
      bloques: [
        { tipo: 'titulo', nivel: 1, trozos: [trozo('Nombre del archivo, que nadie ve')] },
        { tipo: 'parrafo', trozos: [trozo('Aviso corto de prueba', { negrita: true })] },
        { tipo: 'parrafo', trozos: [trozo('El completo está en '), trozo('el aviso', { enlace: '/privacidad' }), trozo('.')] },
      ],
    },
    acepto_al_crear: [trozo(`${frase}: aceptas `), trozo('los términos', { enlace: '/terminos#restaurantes' }), trozo(' y recibiste '), trozo('el aviso', { enlace: '/privacidad' }), trozo('.')],
    version_terminos: version,
  });

export const SIN_TEXTOS: RespuestaTextos = { publicados: false, en_revision: false, aviso: null, acepto_al_crear: null, version_terminos: null };

/** La fuente del panel con el servidor a mano: cada petición espera a `contestar`, o recibe en el acto `respuesta`. */
export function crearTextosSimulados(respuesta?: unknown) {
  const esperando: { resolver: (r: unknown) => void; rechazar: (e: unknown) => void }[] = [];
  const peticiones: { cache?: RequestCache }[] = [];
  let enElActo = respuesta;
  const textos = crearTextosDelPanel(({ signal, cache }) => {
    peticiones.push({ cache });
    if (enElActo instanceof Error) return Promise.reject(enElActo);
    if (enElActo !== undefined) return Promise.resolve(enElActo);
    return new Promise((resolver, rechazar) => {
      esperando.push({ resolver, rechazar });
      signal.addEventListener('abort', () => rechazar(new DOMException('Abandonada', 'AbortError')));
    });
  });
  return {
    textos,
    peticiones,
    /** Lo que contesta en el acto desde ahora; `undefined`, nada hasta `contestar`. */
    responderCon: (r: unknown) => void (enElActo = r),
    contestar(r: unknown) {
      const una = esperando.shift();
      if (!una) throw new Error('Nadie ha pedido los textos.');
      if (r instanceof Error) una.rechazar(r);
      else una.resolver(r);
    },
  };
}

const PIDE_ACEPTAR = new Set(['falta_aceptar', 'nuevos_piden_aceptarse']);

export function avisoLegal(tipo: AvisoDeTextos['tipo'], resto: Partial<AvisoDeTextos> = {}): AvisoDeTextos {
  const version = resto.acepta ?? 1;
  const acepta = PIDE_ACEPTAR.has(tipo) ? version : null;
  return cumple('AvisoDeTextos', {
    tipo,
    clave: acepta ? `terminos/${version}` : `clave-de-${tipo}`,
    bloques: [{ tipo: 'parrafo', trozos: [trozo(`Frase de prueba: ${tipo}.`)] }],
    pagina: null,
    pagina_aceptada: null,
    ...resto,
    acepta,
  });
}

/**
 * El servidor de la franja (T-4.116 y T-4.117) para ponerlo delante de otro `fetch` falso: contesta los avisos de cada
 * restaurante, guarda la aceptación y dice cómo va cada uno. `null` es que esa ruta no es suya.
 */
export function crearServidorDeAvisosSimulado(avisos: Record<string, AvisoDeTextos[]>, { vigente = 1 }: { vigente?: number } = {}) {
  const estado = { avisos: { ...avisos }, vigente, aceptadas: {} as Record<string, Aceptacion> };
  const peticiones: { metodo: string; ruta: string; acepto: string | null }[] = [];
  const fallos: Record<'leer' | 'aceptar' | 'ver', (Response | 'sin-red' | 'perdida' | Promise<void>)[]> = { leer: [], aceptar: [], ver: [] };
  const json = (cuerpo: unknown, codigo = 200) => new Response(JSON.stringify(cuerpo), { status: codigo, headers: { 'Content-Type': 'application/json' } });
  const error = (codigo: number, nombre: string, mensaje: string, detalles = {}) => json({ error: { codigo: nombre, mensaje, detalles, request_id: null } }, codigo);

  function aceptar(rid: string, acepto: string | null): Response {
    if (acepto !== `terminos/${estado.vigente}`) {
      return error(409, 'TERMINOS_CAMBIADOS', TERMINOS_CAMBIARON, { vigente: estado.vigente });
    }
    estado.aceptadas[rid] ??= { version: estado.vigente, aceptada_en: '2026-12-29T18:00:00Z' };
    estado.avisos[rid] = (estado.avisos[rid] ?? []).filter((a) => a.acepta === null);
    return json(cumple('AceptacionDeTerminos', estado.aceptadas[rid]));
  }

  async function atender(url: string | URL, init?: RequestInit): Promise<Response | null> {
    const { pathname } = new URL(String(url), 'http://panel.localhost');
    const m = /^\/api\/v1\/admin\/restaurantes\/([^/]+)(\/avisos-legales|\/aceptacion)?$/.exec(pathname);
    const metodo = init?.method ?? 'GET';
    if (!m || (m[2] === undefined && metodo !== 'GET')) return null;
    const rid = m[1]!;
    const cual = m[2] === '/avisos-legales' ? 'leer' : m[2] === '/aceptacion' ? 'aceptar' : 'ver';
    const acepto = new Headers(init?.headers).get('X-Carta-Acepto');
    peticiones.push({ metodo, ruta: pathname.slice('/api/v1'.length), acepto });
    const fallo = fallos[cual].shift();
    if (fallo instanceof Response) return fallo;
    if (fallo === 'sin-red') throw new TypeError('Failed to fetch');
    if (fallo instanceof Promise) await fallo;
    if (init?.signal?.aborted) throw new DOMException('Abandonada', 'AbortError');
    if (cual === 'leer') {
      const suyos = estado.avisos[rid];
      return suyos ? json({ en_revision: false, avisos: suyos } satisfies AvisosDeTextos) : error(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
    }
    if (cual === 'ver') {
      const aceptada = estado.aceptadas[rid] ?? null;
      return json({ id: rid, terminos: { falta: aceptada === null, version: estado.vigente, aceptada } });
    }
    const respuesta = aceptar(rid, acepto);
    if (fallo === 'perdida') throw new TypeError('Failed to fetch');
    return respuesta;
  }

  return {
    estado,
    peticiones,
    atender,
    /** Cómo le va a la siguiente petición: `perdida` se aplica y su respuesta no vuelve; una promesa la retiene. */
    fallar: (cual: keyof typeof fallos, ...cuales: (Response | 'sin-red' | 'perdida' | Promise<void>)[]) => void fallos[cual].push(...cuales),
    aceptaciones: () => peticiones.filter((p) => p.metodo === 'POST'),
    lecturas: () => peticiones.filter((p) => p.ruta.endsWith('/avisos-legales')).length,
    error,
  };
}

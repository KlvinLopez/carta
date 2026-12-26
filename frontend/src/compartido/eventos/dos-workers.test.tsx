/**
 * Corridas al azar de la entrega (T-4.87): `usePiso` y `useEntrada` de verdad, con su canal, contra dos workers simulados
 * (`mocks/dosWorkers.ts`), mientras entran cambios, la pantalla actúa por su cuenta, vuelve la red, se oculta y vuelve la
 * app y se corta la línea. A los 5 s del último suceso la pantalla tiene que enseñar lo que hay: sin esperar al latido.
 *
 * Aquí corren pocas, con semilla fija. Para las del informe: `CORRIDAS=3000 SALIDA=<archivo.json> npx vitest run <esto>`.
 */
import { appendFileSync } from 'node:fs';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RespuestaEstado, ServicioEntrada, SesionEstado } from '../../comensal/entrada/servicio';
import { useEntrada } from '../../comensal/entrada/useEntrada';
import { conSemilla, crearDosWorkers } from '../../mocks/dosWorkers';
import { sinLlaves } from '../../mocks/servicioEntradaSimulado';
import type { ComandasOp, MesasOp, ServicioPiso } from '../../personal/servicio';
import { usePiso } from '../../personal/usePiso';

const CORRIDAS = Number(process.env.CORRIDAS ?? 150);
const SALIDA = process.env.SALIDA;
/** Cuánto se espera tras el último suceso: mucho más que el atraso y la repetición, mucho menos que el latido (25 s). */
const ASENTARSE_MS = 5000;

type Mundo = ReturnType<typeof crearDosWorkers>;
const avanzar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
function ocultar(si: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => si });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
});
afterEach(() => {
  ocultar(false);
  vi.useRealTimers();
});

/** Una pantalla montada: qué versión enseña cada una de sus partes y cómo relee por su cuenta. */
interface Pantalla {
  seVe: () => (number | null)[];
  releer: () => Promise<unknown>;
  /** Los platillos de la orden propia; `null` si no enseña ninguna. */
  miOrden?: () => number | null;
  /** Agrega un platillo a la orden propia: mientras dura, una lectura de la mesa puede no traerlo (`escrituras`). */
  pedir?: () => Promise<void>;
  /** Cuántas veces sonó, si es una pantalla que suena: la del comensal no. */
  sonidos?: () => number;
  /** Las versiones cuya comanda llegó a resaltarse. */
  resaltadas?: () => number[];
  desmontar: () => void;
}

function piso(mundo: Mundo): Pantalla {
  // Cada cambio es una comanda nueva: las de la versión `v` son `c2` … `cv`.
  const comandas = (v: number) => ({ llamadas: [], comandas: Array.from({ length: v - 1 }, (_, i) => ({ id: `c${i + 2}`, mesa_id: 'm', estado: 'abierta' })) }) as unknown as ComandasOp;
  const mesas = (v: number) => ({ yo: { permisos: [] }, mesas: [], v }) as unknown as MesasOp;
  let sonidos = 0;
  const servicio = {
    async mesas(etag, signal, esperada) {
      const r = await mundo.leer(signal, esperada);
      return r.etag === etag ? { sinCambios: true, fecha: null } : { sinCambios: false, datos: mesas(r.version), etag: r.etag, fecha: null };
    },
    async comandas(etag, signal, esperada) {
      const r = await mundo.leer(signal, esperada);
      return r.etag === etag ? { sinCambios: true, fecha: null, version: r.etag } : { sinCambios: false, datos: comandas(r.version), etag: r.etag, fecha: null, version: r.etag };
    },
    abrirLinea: () => mundo.abrirLinea('/api/v1/op/eventos'),
  } as Partial<ServicioPiso> as ServicioPiso;
  const alerta = { sonar: () => void (sonidos += 1), soltar: () => {} };
  const resaltadas = new Set<string>();
  const h = renderHook(() => {
    const p = usePiso({ servicio, alerta, alNoAutorizado: () => {}, alFin: () => {} });
    for (const id of p.resaltadas) resaltadas.add(id);
    return p;
  });
  return {
    seVe: () => [(h.result.current.mesas as unknown as { v: number } | null)?.v ?? null, h.result.current.comandas ? h.result.current.comandas.comandas.length + 1 : null],
    releer: () => h.result.current.recargar(),
    sonidos: () => sonidos,
    resaltadas: () => [...resaltadas].filter((id) => id !== 'm').map((id) => Number(id.slice(1))),
    desmontar: h.unmount,
  };
}

const YO = { id: 'm-1', alias: 'Luz', color_avatar: '#4F1728', rol: 'host' as const };
const SESION = { id: 's-1', estado: 'activa' as const, mesa: { numero: 7, capacidad: 4 }, restaurante: { id: 'r', nombre: 'La Ceiba', slug: 'la-ceiba', logo_url: null, tema: 'vino' } };

function mesa(mundo: Mundo): Pantalla {
  const servicio: ServicioEntrada = {
    ...sinLlaves,
    entrar: async () => ({ sesion: SESION, miembro: YO }),
    async estado(etag, signal, esperada): Promise<RespuestaEstado> {
      const r = await mundo.leer(signal, esperada);
      if (r.etag === etag) return { sinCambios: true };
      // Cada cambio es un platillo más en la orden propia; sin ninguno no hay orden, como en el servidor.
      const mi_orden = r.version === 1 ? null : ({ estado: 'armando', items: Array.from({ length: r.version - 1 }, (_, i) => ({ id: `i${i + 2}` })) } as unknown as SesionEstado['mi_orden']);
      const estado: SesionEstado = { id: SESION.id, estado: 'activa', mesa: SESION.mesa, yo: YO.id, listos: r.version, total_miembros: 1, miembros: [{ ...YO, estado: 'armando' }], mi_orden };
      return { sinCambios: false, estado, etag: r.etag };
    },
    cambiarAlias: () => Promise.reject(new Error('no se usa')),
    salir: () => Promise.reject(new Error('no se usa')),
    abrirLinea: () => mundo.abrirLinea('/api/v1/p/sesion/eventos'),
  };
  const h = renderHook(() => useEntrada('codigo-de-prueba', servicio));
  const estado = () => (h.result.current.vista.fase === 'lista' ? h.result.current.vista.estado : null);
  return {
    seVe: () => [estado()?.listos ?? null],
    miOrden: () => estado()?.mi_orden?.items.length ?? null,
    async pedir() {
      const terminar = h.result.current.escrituras.empezar();
      await mundo.actuar();
      terminar();
    },
    releer: () => h.result.current.releer(),
    desmontar: h.unmount,
  };
}

/** La mesa de quien además pide: lo que se ve son dos cosas, la mesa y su orden, y las dos tienen que ser de ahora. */
function mesaQuePide(mundo: Mundo): Pantalla {
  const p = mesa(mundo);
  return { ...p, seVe: () => [...p.seVe(), (p.miOrden!() ?? 0) + 1] };
}

async function corrida(semilla: number, atrasoMs: number, montar: (m: Mundo) => Pantalla) {
  const azar = conSemilla(semilla);
  const suyo = vi.spyOn(Math, 'random').mockImplementation(conSemilla(semilla ^ 0x5bd1e995)); // el azar de la repetición
  const mundo = crearDosWorkers({ azar, atrasoMs });
  const p = montar(mundo);
  await avanzar(2000);
  let retrocesos = 0;
  let porAvisoViejo = 0;
  let visto = p.seVe();
  /** Avanza mirando cada poco si algo que ya se veía dejó de verse. */
  const pasar = async (ms: number) => {
    for (let t = 0; t < ms; t += 25) {
      await avanzar(Math.min(25, ms - t));
      const ahora = p.seVe();
      if (ahora.some((v, i) => (v ?? 0) < (visto[i] ?? 0))) {
        retrocesos += 1;
        if (mundo.avisoViejo()) porAvisoViejo += 1;
      }
      visto = ahora;
    }
  };
  // Pocos sucesos y muy seguidos: lo que importa es lo que se cruza con una lectura o con un aviso que todavía no llega.
  const sucesos = 2 + Math.floor(azar() * 5);
  const pide = montar === mesaQuePide;
  for (let i = 0; i < sucesos; i++) {
    const x = azar();
    if (pide && x < 0.7) {
      // «Yo pago la de Ana» relee sin esperar a que terminen los platillos que se están agregando.
      if (x < 0.3) mundo.escribir();
      else if (x < 0.6) void p.pedir!().then(() => p.releer());
      else void p.releer();
    } else if (x < 0.4) mundo.escribir();
    else if (x < 0.65) {
      // Una acción de esta pantalla que salió, o que el servidor rechazó, y su lectura.
      void (azar() < 0.5 ? mundo.actuar() : Promise.resolve()).then(() => p.releer());
    } else if (x < 0.85) act(() => void window.dispatchEvent(new Event('online')));
    else if (x < 0.97) {
      act(() => ocultar(true));
      await pasar(azar() * (azar() < 0.7 ? 60 : 1500));
      act(() => ocultar(false));
    } else mundo.cortar();
    await pasar(azar() * (azar() < 0.8 ? 100 : 900));
  }
  await pasar(ASENTARSE_MS);
  const falta = () => p.seVe().some((v) => v !== mundo.version());
  const atorada = falta();
  await avanzar(27_000);
  const comandas = mundo.version() - 1;
  const r = {
    semilla,
    atrasoMs,
    atorada,
    trasElLatido: falta(),
    retrocesos,
    porAvisoViejo,
    // Varias que llegan en una lectura son un solo toque: puede haber menos sonidos que comandas, nunca más.
    sonidosDeMas: p.sonidos ? Math.max(0, p.sonidos() - comandas) : 0,
    muda: p.sonidos !== undefined && comandas > 0 && p.sonidos() === 0,
    calladas: p.resaltadas ? comandas - p.resaltadas().length : 0,
    ...mundo.cuentas(),
  };
  p.desmontar();
  suyo.mockRestore();
  return r;
}

describe('dos workers, uno atrasado, y todo lo que puede pasar a la vez', () => {
  async function muchasCorridas(nombre: string, atrasoMs: number, montar: (m: Mundo) => Pantalla) {
    const todas: Awaited<ReturnType<typeof corrida>>[] = [];
    for (let s = 1; s <= CORRIDAS; s++) todas.push(await corrida(s, atrasoMs, montar));
    const suma = (f: (r: (typeof todas)[number]) => number) => todas.reduce((a, r) => a + f(r), 0);
    if (SALIDA) {
      const linea = { pantalla: nombre, atrasoMs, corridas: CORRIDAS, atoradas: suma((r) => +r.atorada), trasElLatido: suma((r) => +r.trasElLatido), retrocesos: suma((r) => r.retrocesos), porAvisoViejo: suma((r) => r.porAvisoViejo), sonidosDeMas: suma((r) => r.sonidosDeMas), peticiones: suma((r) => r.peticiones), deLaBase: suma((r) => r.deLaBase) };
      appendFileSync(SALIDA, `${JSON.stringify(linea)}\n`);
      return [];
    }
    expect(todas.filter((r) => r.atorada || r.trasElLatido).map((r) => r.semilla)).toEqual([]);
    return todas;
  }

  // @ac AC-13.2
  // @ac AC-40.2
  // @ac AC-40.6
  it.each([270, 700])('el piso, con %i ms de atraso: nada se queda viejo y cada comanda suena una vez', async (atrasoMs) => {
    const todas = await muchasCorridas('el piso', atrasoMs, piso);
    expect(todas.filter((r) => r.sonidosDeMas > 0 || r.calladas > 0 || r.muda).map((r) => r.semilla)).toEqual([]);
  }, 3_600_000);

  // @ac AC-40.2
  // @ac AC-40.6
  it.each([
    ['la mesa', 270, mesa],
    ['la mesa', 700, mesa],
    ['la mesa de quien pide', 0, mesaQuePide],
    ['la mesa de quien pide', 700, mesaQuePide],
  ] as const)('%s, con %i ms de atraso: nada se queda viejo', async (nombre, atrasoMs, montar) => void (await muchasCorridas(nombre, atrasoMs, montar)), 3_600_000);
});

describe('pedir y recargar, con las lecturas en el worker atrasado', () => {
  // Lo que se midió en el navegador (`docs/plan/perf/2026-12-25-version-esperada/recarga.mjs`): la primera lectura decía
  // que no había orden, la repetición era un 304 y la orden no salía hasta el latido.
  // @ac AC-10.3
  // @ac AC-40.2
  it.each([700, 1500, 5000])('con %i ms de atraso, la orden sale completa en menos de 2.5 s', async (atrasoMs) => {
    for (let semilla = 1; semilla <= 10; semilla++) {
      const mundo = crearDosWorkers({ azar: conSemilla(semilla), atrasoMs, fijo: { lectura: 'atrasado', linea: 'alDia' } });
      // De a poco: React no pinta, y el canal no arranca, hasta que termina cada `act`.
      const pasar = async (ms: number) => {
        for (let t = 0; t < ms; t += 25) await avanzar(25);
      };
      const antes = mesa(mundo);
      await pasar(2000);
      expect(antes.seVe()).toEqual([1]);
      antes.desmontar();
      for (let i = 0; i < 4; i++) mundo.escribir();
      const sinDecirNada = mundo.leer(undefined, null); // el control: el atrasado todavía contesta lo de antes
      const recargada = mesa(mundo);
      await pasar(2500);
      expect({ semilla, atrasado: (await sinDecirNada).version, platillos: recargada.miOrden!() }).toEqual({ semilla, atrasado: 1, platillos: 4 });
      recargada.desmontar();
    }
  });
});

/**
 * Con la línea abierta en el atrasado, volver la red o una acción propia trae la comanda del otro worker; la repetición
 * pide lo último que anunció la línea, que es lo de antes, y la comanda desaparece hasta que ese worker se entera. Que
 * desaparezca **se mide, no se arregla aquí** (T-4.95, punto 4: AC-40.2 pide esa repetición); que suene otra vez, no pasa.
 */
type Disparo = 'vuelve la red' | 'una acción propia';
async function conLaLineaEnElAtrasado(semilla: number, disparo: Disparo, atrasoMs: number, pasoMs = 25) {
  const azar = conSemilla(semilla);
  const suyo = vi.spyOn(Math, 'random').mockImplementation(conSemilla(semilla ^ 0x5bd1e995));
  const mundo = crearDosWorkers({ azar, atrasoMs, fijo: { linea: 'atrasado' } });
  const p = piso(mundo);
  for (let t = 0; t < 2000; t += 25) await avanzar(25);
  mundo.escribir();
  const empezo = Date.now();
  await avanzar(azar() * 100);
  if (disparo === 'vuelve la red') act(() => void window.dispatchEvent(new Event('online')));
  else void p.releer();
  let seVioEn: number | null = null;
  let seFueEn: number | null = null;
  let volvioEn: number | null = null;
  while (Date.now() - empezo < atrasoMs + 2000) {
    await avanzar(pasoMs);
    const seVe = p.seVe()[1] === 2;
    const ms = Date.now() - empezo;
    if (seVe && seVioEn === null) seVioEn = ms;
    if (!seVe && seVioEn !== null && seFueEn === null) seFueEn = ms;
    if (seVe && seFueEn !== null && volvioEn === null) volvioEn = ms;
  }
  const sonidos = p.sonidos!();
  mundo.escribir(); // otra comanda: ésa sí es nueva
  await avanzar(atrasoMs + 2000);
  const conOtra = p.sonidos!();
  p.desmontar();
  suyo.mockRestore();
  return { semilla, seVioEn, seFueEn, volvioEn, sonidos, conOtra };
}

describe('la comanda que se ve, desaparece y vuelve', () => {
  // Los dos casos del informe de T-4.87 (`docs/plan/perf/2026-12-25-version-esperada.md`).
  // @ac AC-13.2
  it.each(['vuelve la red', 'una acción propia'] as const)('%s con la línea abierta en el worker atrasado: suena una vez, y la siguiente también', async (disparo) => {
    const todas: Awaited<ReturnType<typeof conLaLineaEnElAtrasado>>[] = [];
    for (let semilla = 1; semilla <= 300; semilla++) todas.push(await conLaLineaEnElAtrasado(semilla, disparo, 700));
    expect(todas.filter((r) => r.volvioEn !== null).length).toBeGreaterThan(3); // el control: en varias desapareció y volvió
    expect(todas.filter((r) => r.sonidos !== 1 || r.conOtra !== 2)).toEqual([]);
  });
});

/** Cuánto dura la desaparición y con qué atraso: para el informe, no se exige. */
if (SALIDA) {
  describe('cuánto dura la desaparición', () => {
    const casos = (['vuelve la red', 'una acción propia'] as const).flatMap((d) => [100, 200, 300, 400, 500, 600, 700, 1000, 1500, 3000].map((ms) => [d, ms] as const));
    it.each(casos)('%s, con %i ms de atraso', async (disparo, atrasoMs) => {
      const duraciones: number[] = [];
      let masDeUnSonido = 0;
      let sinVolver = 0;
      for (let semilla = 1; semilla <= CORRIDAS; semilla++) {
        const r = await conLaLineaEnElAtrasado(semilla, disparo, atrasoMs, 5);
        if (r.sonidos > 1) masDeUnSonido += 1;
        if (r.seFueEn === null) continue;
        if (r.volvioEn === null) sinVolver += 1;
        else duraciones.push(r.volvioEn - r.seFueEn);
      }
      duraciones.sort((a, b) => a - b);
      const cuantil = (q: number) => duraciones[Math.min(duraciones.length - 1, Math.floor(q * duraciones.length))] ?? null;
      appendFileSync(SALIDA, `${JSON.stringify({ medida: 'desaparición', disparo, atrasoMs, corridas: CORRIDAS, desaparece: duraciones.length + sinVolver, sinVolver, medianaMs: cuantil(0.5), p95Ms: cuantil(0.95), maximoMs: duraciones.at(-1) ?? null, masDeUnSonido })}\n`);
    }, 3_600_000);
  });
}

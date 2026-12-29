// T-4.125: secuencias al azar, con semilla, de lo que se hace en la lista del menú con mala señal: interruptores, alérgenos y orden
// contra un modelo del servidor. No busca un caso: busca el que a nadie se le ocurrió. Una que falla dice su semilla y sus pasos, y
// `SEMILLA=<n> npx vitest run src/admin/menu/admin-menu-al-azar.test.tsx` corre sólo ésa; `SECUENCIAS=<n>`, más.
//
// Lo que no sabe hacer, porque es un límite conocido (02 §10.4): que entre tarde una escritura que ya se dio por perdida.
import { act, cleanup, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { montarMenu, pararElReloj, SIN_RED, type M } from './utilesPrueba';

const entorno = (nombre: string) => Number((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env[nombre] ?? 0);
const SOLA = entorno('SEMILLA');
const SECUENCIAS = entorno('SECUENCIAS') || 240;
const TANDAS = 8;
const PASOS = 40;

/** mulberry32: el mismo número da siempre la misma secuencia. */
function dado(semilla: number) {
  let a = semilla;
  const azar = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { uno: <T,>(de: readonly T[]): T => de[Math.floor(azar() * de.length)]!, pasa: (veces: number) => azar() < veces };
}

const CARTA: Partial<Platillo>[] = [
  { nombre: 'Agua' },
  { nombre: 'Esquites', descripcion: 'Con mayonesa' },
  { nombre: 'Sopa', descripcion: 'Con queso', etiquetas: ['vegano'] },
  { nombre: 'Tlayuda', alergenos: ['huevo', 'lacteos'], etiquetas: ['vegano'] },
  { nombre: 'Mole', activo: false },
];
const CLAVES: Record<string, string> = { Huevo: 'huevo', huevo: 'huevo', Lácteos: 'lacteos', lácteos: 'lacteos' };

type Peticion = { que: string; soltar: () => void; perder: () => void };

/** Cada petición corre su suerte: contesta, tarda, se pierde (habiendo entrado o no) o el servidor dice que no. */
function malaSenal(m: M, { uno, pasa }: ReturnType<typeof dado>, sinPerdidas: boolean) {
  const enCamino: Peticion[] = [];
  const red = { sana: false, enCamino };
  for (const metodo of ['cambiarPlatillo', 'darDeBaja', 'reordenarPlatillos', 'listarPlatillos'] as const) {
    const real = m.sim.servicio[metodo].bind(m.sim.servicio) as (...a: unknown[]) => Promise<unknown>;
    Object.assign(m.sim.servicio, {
      [metodo]: async (...a: unknown[]) => {
        const suerte = red.sana || sinPerdidas ? 'bien' : uno(['bien', 'bien', 'bien', 'sin respuesta', 'nunca llegó', 'dice que no']);
        const alSalir = pasa(0.5);
        const tarda = !red.sana && pasa(0.6);
        const cortada = () => a.some((x) => x instanceof AbortSignal && x.aborted);
        const entra = async () => {
          if (suerte === 'nunca llegó') throw SIN_RED();
          if (suerte === 'dice que no') throw new ErrorApi(409, 'CONFLICTO', 'El servidor dijo que no.');
          const x = structuredClone(await real(...a));
          if (suerte === 'sin respuesta') throw SIN_RED();
          return x;
        };
        if (!tarda) return entra();
        const yaEntro = alSalir ? await Promise.allSettled([entra()]) : null;
        const llego = await new Promise<boolean>((r) => enCamino.push({ que: metodo, soltar: () => r(true), perder: () => r(false) }));
        if (!llego || cortada()) throw SIN_RED(); // lo que no había entrado ya no entra
        if (!yaEntro) return entra();
        if (yaEntro[0].status === 'rejected') throw yaEntro[0].reason;
        return yaEntro[0].value;
      },
    });
  }
  return red;
}

async function unaSecuencia(semilla: number, avanzar: (ms: number) => void) {
  const azar = dado(semilla);
  const { uno, pasa } = azar;
  const sinPerdidas = semilla % 3 === 0;
  const m = montarMenu({ platillos: CARTA.map((p, i) => platilloDe(i + 1, p)) });
  const respira = () =>
    act(async () => {
      for (let i = 0; i < 25; i += 1) await Promise.resolve();
    });
  await respira();
  const red = malaSenal(m, azar, sinPerdidas);
  const pasos: string[] = [];
  /** Lo último que se tocó de cada interruptor, y lo último que se contestó de cada alérgeno. */
  const tocado = new Map<string, boolean>();
  const contestado = new Map<string, boolean>();

  const botones = (etiqueta: RegExp) =>
    [...document.querySelectorAll<HTMLElement>('button')].filter(
      (b) => !(b as HTMLButtonElement).disabled && etiqueta.test(b.getAttribute('aria-label') ?? ''),
    );
  const vista = (cual: 'Activos' | 'Dados de baja') => {
    const chip = [...document.querySelectorAll<HTMLElement>('button[aria-pressed]')].find((b) => b.textContent!.startsWith(cual))!;
    if (chip.getAttribute('aria-pressed') !== 'true') fireEvent.click(chip);
  };
  const tocar = (que: HTMLElement | undefined, paso = que?.getAttribute('aria-label')) => {
    if (!que) return false;
    pasos.push(paso ?? '');
    fireEvent.click(que, { detail: 0 });
    return true;
  };
  const HACER: Record<string, () => void> = {
    interruptor() {
      const cual = uno(botones(/^(Disponible|Activo): /));
      if (!cual) return;
      const [campo, nombre] = cual.getAttribute('aria-label')!.split(': ') as [string, string];
      const a = cual.getAttribute('aria-checked') !== 'true';
      tocar(cual, `${campo} ${nombre} → ${a ? 'sí' : 'no'}`);
      if (campo === 'Activo' && !a) {
        fireEvent.click([...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent === 'Dar de baja')!);
      }
      tocado.set(`${campo} ${nombre}`, a);
    },
    alergeno() {
      avanzar(600);
      const cual = uno(botones(/^(Marcar .+|No lo lleva|Lleva .+|No lleva .+|Es vegano): /));
      if (!cual) return;
      const [que, resto] = cual.getAttribute('aria-label')!.split(': ') as [string, string];
      const pregunta = cual.closest<HTMLElement>('li > div')!;
      const nombre = pregunta.closest('li')!.querySelector('h3')!.textContent!;
      const alergeno = Object.entries(CLAVES).find(([x]) => pregunta.querySelector(`button[aria-label^="Lleva ${x}:"], button[aria-label^="Marcar ${x}:"]`))![1];
      tocar(cual, `${que}: ${resto}`);
      const soloPregunta = que.startsWith('Marcar') && [...pregunta.querySelectorAll('button')].some((b) => /^(Lleva|Es) /.test(b.getAttribute('aria-label') ?? ''));
      if (!soloPregunta) contestado.set(`${nombre} ${alergeno}`, /^(Marcar|Lleva)/.test(que));
    },
    mover() {
      const asa = uno(botones(/^Reordenar /));
      if (!asa) return;
      const key = uno(['ArrowDown', 'ArrowUp']);
      pasos.push(`${asa.getAttribute('aria-label')} ${key}`);
      fireEvent.keyDown(asa, { key });
    },
    contesta() {
      if (red.enCamino.length === 0) return;
      const [x] = red.enCamino.splice(red.enCamino.indexOf(uno(red.enCamino)), 1);
      pasos.push(`contesta ${x!.que}`);
      x!.soltar();
    },
    lista: () => (pasos.push('la otra lista'), vista(uno(['Activos', 'Dados de baja']))),
    reintentar: () => void tocar(uno(botones(/^Reintentar: /))),
    cerrar: () => void (avanzar(600), tocar(uno(botones(/^Cerrar aviso: /)))),
  };
  const QUE = ['interruptor', 'interruptor', 'interruptor', 'alergeno', 'alergeno', 'mover', 'contesta', 'contesta', 'contesta', 'lista', 'reintentar', 'cerrar'];

  for (let i = 0; i < PASOS; i += 1) {
    HACER[uno(QUE)]!();
    avanzar(uno([0, 100, 600]));
    if (pasa(0.25)) await act(() => vi.advanceTimersByTimeAsync(450)); // la pausa de las flechas
    if (!sinPerdidas && pasa(0.03)) {
      pasos.push('pasan 15 s');
      red.enCamino.splice(0).forEach((x) => x.perder());
      await act(() => vi.advanceTimersByTimeAsync(15_000));
    }
    await respira();
  }
  /** Hasta que no quede nada en camino. */
  const termina = async () => {
    for (let i = 0; i < 60; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(450));
      red.enCamino.splice(0).forEach((x) => x.soltar());
      await respira();
      if (red.enCamino.length === 0 && !document.querySelector('[aria-busy="true"]') && i > 1) return;
    }
    throw new Error('Nunca terminó.');
  };
  await termina();

  const falta: string[] = [];
  /** Lo que se ve de cada platillo en las dos listas, contra la base. `perdona`: qué puede no coincidir si se dice. */
  const comparar = (perdona: 'lo que diga' | 'el orden') => {
    const vistos: string[] = [];
    for (const cual of ['Activos', 'Dados de baja'] as const) {
      vista(cual);
      const filas = [...document.querySelectorAll<HTMLElement>('[data-fila]')];
      const nombres = filas.map((f) => f.querySelector('[data-cubre]')!.getAttribute('aria-label')!.replace('Editar ', ''));
      vistos.push(...nombres);
      filas.forEach((f, i) => {
        const p = m.sim.platillos.find((x) => x.nombre === nombres[i])!;
        const checado = f.querySelector(`[aria-label^="Disponible: "]`)!.getAttribute('aria-checked') === 'true';
        const loDice = f.querySelector('button[aria-label^="Reintentar: "]') !== null;
        if (perdona === 'lo que diga' && loDice) return;
        if (checado !== p.disponible) falta.push(`${p.nombre}: se ve ${checado ? 'disponible' : 'agotado'} y está al revés`);
        if ((cual === 'Activos') !== p.activo) falta.push(`${p.nombre}: se ve en «${cual}» y está al revés`);
      });
      if (cual === 'Activos') {
        const enLaBase = m.sim.platillos.filter((p) => nombres.includes(p.nombre)).sort((a, b) => a.orden - b.orden).map((p) => p.nombre);
        const loDice = [...document.querySelectorAll('[role="alert"]')].some((x) => x.closest('[data-fila], section') === null);
        if (!loDice && nombres.join() !== enLaBase.join()) falta.push(`el orden: se ve ${nombres.join()} y es ${enLaBase.join()}`);
      }
    }
    if ([...vistos].sort().join() !== CARTA.map((p) => p.nombre).sort().join()) falta.push(`las filas: ${vistos.join()}`);
  };
  /** El último «sí lo lleva» está en la base o a la vista. */
  const alergenos = () => {
    vista('Activos');
    for (const [llave, si] of contestado) {
      const [nombre, alergeno] = llave.split(' ') as [string, string];
      const p = m.sim.platillos.find((x) => x.nombre === nombre)!;
      // En la otra lista no se pregunta. Si es porque no se sabe dónde está, ya lo dijo `comparar`.
      if (!si || botones(new RegExp(`^Editar ${nombre}$`)).length === 0 || (p.alergenos.includes(alergeno) && !p.etiquetas.includes('vegano'))) continue;
      const pregunta = Object.keys(CLAVES).some((x) => CLAVES[x] === alergeno && botones(new RegExp(`^(Marcar|Lleva) ${x}: ${nombre}$`)).length > 0);
      if (!pregunta) falta.push(`${nombre}: el último «sí» de ${alergeno} no quedó ni se ve`);
    }
  };
  comparar('lo que diga');
  alergenos();
  if (sinPerdidas) {
    for (const [llave, valor] of tocado) {
      const [campo, nombre] = llave.split(' ') as [string, string];
      const p = m.sim.platillos.find((x) => x.nombre === nombre)!;
      if ((campo === 'Activo' ? p.activo : p.disponible) !== valor) falta.push(`${llave}: lo último que se tocó no es lo que quedó`);
    }
  }
  // Vuelve la señal: con «Reintentar» queda todo al día.
  red.sana = true;
  for (const cual of ['Activos', 'Dados de baja'] as const) {
    vista(cual);
    for (let i = 0; i < 9 && tocar(botones(/^Reintentar: /)[0]); i += 1) await termina();
  }
  comparar('el orden'); // no tiene «Reintentar»: su aviso se queda hasta que se cierra
  alergenos();
  expect(falta, `SEMILLA=${semilla}\n${pasos.join('\n')}`).toEqual([]);
  return { pasos, perdidas: !sinPerdidas };
}

describe('la lista del menú, al azar', () => {
  let avanzar: (ms: number) => void;
  beforeEach(() => {
    avanzar = pararElReloj();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const tandas = SOLA ? [[SOLA, SOLA]] : Array.from({ length: TANDAS }, (_, i) => [Math.floor((i * SECUENCIAS) / TANDAS) + 1, Math.floor(((i + 1) * SECUENCIAS) / TANDAS)]);
  // @ac AC-16.1 AC-47.6 AC-47.9 AC-47.21
  it.each(tandas)(
    'semillas %i a %i: sin nada en camino la fila enseña lo que hay o lo dice, y el último «sí lo lleva» está guardado o a la vista',
    async (desde, hasta) => {
      for (let semilla = desde!; semilla <= hasta!; semilla += 1) {
        await unaSecuencia(semilla, avanzar);
        cleanup();
      }
    },
    600_000,
  );
});

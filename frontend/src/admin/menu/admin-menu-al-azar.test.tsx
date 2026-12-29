// T-4.125: secuencias al azar, con semilla, de lo que se hace en la lista del menú con mala señal: interruptores, alérgenos, orden y
// cambiar de categoría en la hoja, contra un modelo del servidor. No busca un caso: busca el que a nadie se le ocurrió. Una que falla dice su semilla y sus pasos, y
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

/** Dos grupos, uno sin categoría, y en cada uno alguno de baja **en medio**: ahí se ve si el orden también lo recorrió a él. */
const CARTA: Partial<Platillo>[] = [
  { nombre: 'Agua' },
  { nombre: 'Mole', activo: false },
  { nombre: 'Esquites', descripcion: 'Con mayonesa' },
  { nombre: 'Sopa', descripcion: 'Con queso', etiquetas: ['vegano'] },
  { nombre: 'Tlayuda', alergenos: ['huevo', 'lacteos'], etiquetas: ['vegano'] },
  ...['Café', 'Atole', 'Té', 'Flan'].map((nombre, i) => ({ nombre, categoria_id: null, orden: i + 1, activo: nombre !== 'Atole' })),
];
/** Los que se cambian de categoría en su hoja: su texto no nombra ningún alérgeno, y no hay nada más que contestar. */
const DE_LA_HOJA = ['Agua', 'Mole', 'Café', 'Atole', 'Té', 'Flan'];
const CLAVES: Record<string, string> = { Huevo: 'huevo', huevo: 'huevo', Lácteos: 'lacteos', lácteos: 'lacteos' };

type Peticion = { que: string; soltar: () => void; perder: () => void };
/** Qué puede fallar. Con sólo el orden, todo lo demás se sabe siempre, y no hay nada que perdonar. */
type Falla = 'nada' | 'el orden' | 'todo';
const SIN_FALLAR = ['bien'] as const;
const LO_QUE_PASA = ['bien', 'bien', 'bien', 'sin respuesta', 'nunca llegó', 'dice que no'] as const;

/** Cada petición corre su suerte: contesta, tarda, se pierde (habiendo entrado o no) o el servidor dice que no. */
function malaSenal(m: M, { uno, pasa }: ReturnType<typeof dado>, falla: Falla) {
  const enCamino: Peticion[] = [];
  /** `sinReleer`: después de un orden que no quedó tampoco se pudo leer la carta. Sólo entonces puede no coincidir, y hay un aviso. */
  const red = { sana: false, enCamino, sinReleer: false, enLaHoja: false };
  /** La lista de los de baja que se acaba de pedir. Si en el mismo instante se pide la de activos, es la carta entera, que se relee. */
  let deBaja: { entera: boolean } | null = null;
  for (const metodo of ['cambiarPlatillo', 'darDeBaja', 'reordenarPlatillos', 'listarPlatillos'] as const) {
    const real = m.sim.servicio[metodo].bind(m.sim.servicio) as (...a: unknown[]) => Promise<unknown>;
    Object.assign(m.sim.servicio, {
      [metodo]: async (...a: unknown[]) => {
        const puedeFallar = !red.sana && (falla === 'todo' || (falla === 'el orden' && metodo === 'reordenarPlatillos'));
        const suerte = uno(puedeFallar ? LO_QUE_PASA : SIN_FALLAR);
        const [, lista] = a as [unknown, { activo: boolean; categoriaId?: string }];
        let releyendo = { entera: false };
        if (metodo === 'listarPlatillos' && !lista.categoriaId) {
          if (!lista.activo) deBaja = releyendo;
          else if (deBaja) (releyendo = deBaja).entera = true;
          void Promise.resolve().then(() => (deBaja = null));
        }
        const alSalir = pasa(0.5);
        // La hoja que contesta después de un orden que salió antes que ella: límite conocido (04 §11).
        const tarda = !red.sana && !red.enLaHoja && pasa(0.6);
        const cortada = () => a.some((x) => x instanceof AbortSignal && x.aborted);
        const entra = async () => {
          if (suerte === 'nunca llegó') throw SIN_RED();
          if (suerte === 'dice que no') throw new ErrorApi(409, 'CONFLICTO', 'El servidor dijo que no.');
          const x = structuredClone(await real(...a));
          if (suerte === 'sin respuesta') throw SIN_RED();
          return x;
        };
        const contesta = async () => {
          if (!tarda) return entra();
          const yaEntro = alSalir ? await Promise.allSettled([entra()]) : null;
          const llego = await new Promise<boolean>((r) => enCamino.push({ que: metodo, soltar: () => r(true), perder: () => r(false) }));
          if (!llego || cortada()) throw SIN_RED(); // lo que no había entrado ya no entra
          if (!yaEntro) return entra();
          if (yaEntro[0].status === 'rejected') throw yaEntro[0].reason;
          return yaEntro[0].value;
        };
        try {
          return await contesta();
        } catch (error) {
          if (releyendo.entera) red.sinReleer = true;
          throw error;
        }
      },
    });
  }
  return red;
}

async function unaSecuencia(semilla: number, avanzar: (ms: number) => void) {
  const azar = dado(semilla);
  const { uno, pasa } = azar;
  const falla = (['nada', 'todo', 'el orden'] as const)[semilla % 3]!;
  const m = montarMenu({ platillos: CARTA.map((p, i) => platilloDe(i + 1, p)) });
  const respira = () =>
    act(async () => {
      for (let i = 0; i < 25; i += 1) await Promise.resolve();
    });
  await respira();
  const red = malaSenal(m, azar, falla);
  const pasos: string[] = [];
  const falta: string[] = [];
  /** Lo último que se tocó de cada interruptor, y lo último que se contestó de cada alérgeno. */
  const tocado = new Map<string, boolean>();
  const contestado = new Map<string, boolean>();

  /** Los que ya cambiaron de categoría: que además vuelvan sin que se sepa, o con un orden en camino, es un límite conocido (04 §11). */
  const mudados = new Set<string>();
  const ordenando = () => red.enCamino.some((x) => /^(reordenar|listar)/.test(x.que));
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
    fireEvent.click(que, { detail: 1 }); // con el dedo: pasa por las guardas de lo que se acaba de mover
    return true;
  };
  /** La hoja abierta se cierra, haya guardado o no: lo que mandó sigue en camino. */
  const salirDeLaHoja = async () => {
    const hoja = document.querySelector('[role="dialog"]');
    if (!hoja) return;
    fireEvent.keyDown(hoja, { key: 'Escape' });
    const descartar = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Descartar');
    if (descartar) fireEvent.click(descartar);
    await respira();
  };
  const HACER: Record<string, () => void | Promise<void>> = {
    interruptor() {
      const cual = uno([...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')]);
      if (!cual) return;
      const [campo, nombre] = cual.getAttribute('aria-label')!.split(': ') as [string, string];
      const a = cual.getAttribute('aria-checked') !== 'true';
      const paso = `${campo} ${nombre} → ${a ? 'sí' : 'no'}`;
      const entro = () => document.querySelector('[role="dialog"]') !== null || cual.getAttribute('aria-checked') === String(a) || !cual.isConnected;
      tocar(cual, paso);
      if (!entro()) {
        // Su fila se acababa de mover. Pasado ese rato, tiene que entrar.
        avanzar(600);
        tocar(cual, `${paso}, otra vez`);
        if (!entro()) return void falta.push(`${paso}: no responde`);
      }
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
    async hoja() {
      if (falla !== 'todo' && !ordenando()) mudados.clear();
      const nombreDe = (b: HTMLElement) => b.getAttribute('aria-label')!.replace('Editar ', '');
      const editar = uno(botones(/^Editar /).filter((b) => DE_LA_HOJA.includes(nombreDe(b)) && !mudados.has(nombreDe(b))));
      if (!editar) return;
      mudados.add(nombreDe(editar));
      red.enLaHoja = ordenando();
      fireEvent.click(editar);
      await respira();
      // Con algo en duda lee antes de abrirse.
      for (let veces = falla === 'todo' || ordenando() ? 1 : uno([1, 1, 2]); veces > 0; veces -= 1) {
        const categoria = document.querySelector<HTMLSelectElement>('[role="dialog"] select');
        if (!categoria) return;
        fireEvent.change(categoria, { target: { value: categoria.value ? '' : platilloDe(1).categoria_id } });
        pasos.push(`${editar.getAttribute('aria-label')} → ${categoria.value ? 'Tacos' : 'Sin categoría'}`);
        avanzar(600);
        fireEvent.click([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Guardar cambios')!);
        await respira();
        // Se espera a que conteste. Descartarla a media escritura es un límite conocido (04 §11).
        while (document.querySelector('[role="dialog"] [aria-busy="true"]') && red.enCamino.length > 0) {
          HACER.contesta!();
          await respira();
        }
      }
    },
    lista: () => (pasos.push('la otra lista'), vista(uno(['Activos', 'Dados de baja']))),
    reintentar: () => void tocar(uno(reintentables())),
    cerrar: () => void (avanzar(600), tocar(uno(botones(/^Cerrar aviso/)))),
  };
  /** El de una fila dice de quién es; el de arriba, no. */
  const reintentables = () => [...document.querySelectorAll<HTMLElement>('button')].filter((b) => b.textContent === 'Reintentar' && b.getAttribute('aria-busy') !== 'true');
  const QUE = [
    ...['interruptor', 'interruptor', 'interruptor', 'alergeno', 'alergeno', 'mover', 'mover', 'hoja'],
    ...['contesta', 'contesta', 'contesta', 'contesta', 'lista', 'reintentar', 'cerrar'],
  ];

  for (let i = 0; i < PASOS; i += 1) {
    await salirDeLaHoja(); // la que leyó antes de abrirse pudo salir entre dos pasos
    await HACER[uno(QUE)]!();
    await salirDeLaHoja();
    red.enLaHoja = false;
    avanzar(uno([0, 100, 600]));
    if (pasa(0.25)) await act(() => vi.advanceTimersByTimeAsync(450)); // la pausa de las flechas
    if (falla === 'todo' && pasa(0.03)) {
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

  /** Los que tienen arriba «No sabemos si se guardó lo último que cambiaste en «…»»: de ésos tampoco se sabe la categoría. */
  const sinComprobar = () => [...document.querySelectorAll('[role="alert"]')].flatMap((x) => /cambiaste en «(.+)»/.exec(x.textContent!)?.[1] ?? []);
  /** Lo que se ve en las dos listas, contra la base. `perdona`: con mala señal, lo que la pantalla dice que no sabe. */
  const comparar = (perdona: boolean) => {
    const vistos: string[] = [];
    const noSeSabe = sinComprobar();
    for (const cual of ['Activos', 'Dados de baja'] as const) {
      vista(cual);
      const filas = [...document.querySelectorAll<HTMLElement>('[data-fila]')];
      const nombres = filas.map((f) => f.querySelector('[data-cubre]')!.getAttribute('aria-label')!.replace('Editar ', ''));
      vistos.push(...nombres);
      filas.forEach((f, i) => {
        const p = m.sim.platillos.find((x) => x.nombre === nombres[i])!;
        const checado = f.querySelector(`[aria-label^="Disponible: "]`)!.getAttribute('aria-checked') === 'true';
        const loDice = f.querySelector('button[aria-label^="Reintentar: "]') !== null;
        if (perdona && loDice) return;
        if (checado !== p.disponible) falta.push(`${p.nombre}: se ve ${checado ? 'disponible' : 'agotado'} y está al revés`);
        if ((cual === 'Activos') !== p.activo) falta.push(`${p.nombre}: se ve en «${cual}» y está al revés`);
      });
      const deDonde = (p: Platillo) => (p.categoria_id ? 0 : 1);
      const enLaBase = m.sim.platillos
        .filter((p) => nombres.includes(p.nombre))
        .sort((x, y) => deDonde(x) - deDonde(y) || x.orden - y.orden || x.nombre.localeCompare(y.nombre, 'es'))
        .map((p) => p.nombre);
      const seSabe = (de: string[]) => de.filter((x) => !(perdona && noSeSabe.includes(x))).join();
      // El de los de baja no se ve en la carta: cada uno toma su lugar al volver.
      if (cual === 'Activos' && !red.sinReleer && seSabe(nombres) !== seSabe(enLaBase)) falta.push(`el orden en «${cual}»: se ve ${nombres.join()} y es ${enLaBase.join()}`);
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
  comparar(falla === 'todo');
  alergenos();
  if (falla !== 'todo') {
    for (const [llave, valor] of tocado) {
      const [campo, nombre] = llave.split(' ') as [string, string];
      const p = m.sim.platillos.find((x) => x.nombre === nombre)!;
      if ((campo === 'Activo' ? p.activo : p.disponible) !== valor) falta.push(`${llave}: lo último que se tocó no es lo que quedó`);
    }
  }
  // Vuelve la señal. Con «Reintentar» queda al día todo menos un orden que no se pudo releer: ése, al mover otra vez algo de su grupo.
  red.sana = true;
  const mientras = async (siguiente: () => HTMLElement | undefined, paso?: string) => {
    for (let i = 0; i < CARTA.length; i += 1) {
      avanzar(600);
      if (!tocar(siguiente(), paso)) return;
      await termina();
    }
  };
  for (const cual of ['Activos', 'Dados de baja'] as const) {
    vista(cual);
    await mientras(() => reintentables()[0], 'Reintentar');
  }
  await mientras(() => botones(/^Activo: /)[0]);
  comparar(false);
  vista('Activos');
  for (const lista of document.querySelectorAll('section[aria-labelledby] ul')) {
    const asa = lista.querySelector('button[aria-label^="Reordenar "]');
    if (asa) fireEvent.keyDown(asa, { key: 'ArrowDown' });
  }
  await termina();
  red.sinReleer = false;
  comparar(false);
  alergenos();
  expect(falta, `SEMILLA=${semilla}\n${pasos.join('\n')}`).toEqual([]);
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
  // @ac AC-16.1 AC-47.9 AC-47.21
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

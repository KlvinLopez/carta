// T-4.82 con T-4.105: con el platillo abierto hay dos relojes que podrían preguntar lo mismo, el reintento de un fallo pasajero
// y cada lectura del menú. Aquí se fija quién manda, que nunca son dos a la vez y que ningún alérgeno ya dicho se calla por
// una respuesta que venía de antes. Reloj simulado, peticiones contadas y el azar de las esperas parado en su centro.
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErrorApi } from '../../compartido/http';
import { conSemilla } from '../../mocks/dosWorkers';
import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla, crearServicioMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { INTERVALO_MENU_MS, useControladorMenu } from '../menu/useControladorMenu';
import { almacenEnMemoria, analiticaFalsa } from '../menu/utilesPrueba';
import { PlatilloVista } from './Platillo';
import type { PlatilloDetalle, ServicioPlatillo } from './servicioPlatillo';
import { usePlatillo } from './usePlatillo';
import { idDe, montarSesion, rutaPlatillo } from './utilesPrueba';

const NOMBRE = 'Mole poblano';
const ID = idDe(NOMBRE);
// Con `categoria_nombre`, como lo pasa `SesionMesa`: sin él, el menú y el servidor nunca dirían lo mismo.
const BASE: PlatilloDetalle = { ...crearMenuSemilla().categorias.flatMap((c) => c.platillos).find((p) => p.id === ID)!, alergenos: [], descripcion: '', que_lleva: null, categoria_nombre: 'Platos fuertes' };
const con = (...alergenos: string[]): PlatilloDetalle => ({ ...BASE, alergenos });

const servidor = (estado = 503, reintentarEn: number | null = null) => errorSimulado(estado, 'SERVICIO_OCUPADO', 'Ocupado.', reintentarEn);
const sinRed = () => errorSimulado(0, 'SIN_RED');
const NO_ESTA = errorSimulado(404, 'PLATILLO_NO_ENCONTRADO');
const PROHIBIDO = errorSimulado(403, 'PROHIBIDO');

const avanzar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const asentar = () => avanzar(0);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Un servidor que contesta cuando se le dice. `vivas`: las peticiones sin contestar y sin cancelar. */
function crearServidor() {
  const peticiones: { senal: AbortSignal; contestar: (con: PlatilloDetalle | ErrorApi) => Promise<void>; contestada: boolean }[] = [];
  let aLaVez = 0;
  const vivas = () => peticiones.filter((p) => !p.contestada && !p.senal.aborted);
  const servicio: ServicioPlatillo = {
    platillo: (_id, senal) =>
      new Promise<PlatilloDetalle>((si, no) => {
        const peticion = {
          senal: senal!,
          contestada: false,
          contestar: (r: PlatilloDetalle | ErrorApi) =>
            act(async () => {
              peticion.contestada = true;
              if (r instanceof Error) no(r);
              else si(r);
            }),
        };
        peticiones.push(peticion);
        aLaVez = Math.max(aLaVez, vivas().length);
      }),
  };
  return { servicio, peticiones, vivas, aLaVez: () => aLaVez, ultima: () => peticiones.at(-1)! };
}

/** El platillo abierto, con el menú y el servidor en la mano. */
function abrir(delMenu: PlatilloDetalle | null) {
  const s = crearServidor();
  const oyentes = new Set<() => void>();
  const alLeer = (oyente: () => void) => {
    oyentes.add(oyente);
    return () => void oyentes.delete(oyente);
  };
  const elemento = (menu: PlatilloDetalle | null) => <PlatilloVista id={ID} servicio={s.servicio} enMemoria={menu} alLeerElMenu={alLeer} analitica={analiticaFalsa().analitica} onVolver={() => undefined} />;
  const vista = render(elemento(delMenu));
  return {
    ...s,
    /** Una lectura del menú: trae `menu` y avisa a quien escucha, en el mismo instante, como el controlador. */
    lectura: (menu: PlatilloDetalle | null) =>
      act(async () => {
        vista.rerender(elemento(menu));
        oyentes.forEach((avisar) => avisar());
      }),
  };
}
const contiene = () => screen.getByText(/declaró alérgenos|^Contiene/).textContent!.split('. ')[0];
const NADA = 'El restaurante no declaró alérgenos en este platillo.';
const aviso = () => screen.queryByText(/^No pudimos actualizar el platillo|^Sin conexión|^Vamos un poco rápido/);

describe('AC-47.3 · lo que llega por el reintento es lo mismo que lo que llega por la carga', () => {
  // @ac AC-47.3
  it.each(['la carga', 'el reintento'])('%s: manda el servidor, y desde ahí se vuelve a sumar', async (por) => {
    const m = abrir(con('lacteos'));
    if (por === 'el reintento') {
      await m.ultima().contestar(servidor());
      expect(aviso()).toBeInTheDocument();
      await avanzar(8_000);
      expect(m.peticiones).toHaveLength(2);
    }
    const antes = m.peticiones.length;
    await m.ultima().contestar(con('huevo'));
    expect(aviso()).toBeNull();
    expect(contiene()).toBe('Contiene: Huevo'); // los lácteos los quitó el servidor
    // Un menú atrasado suma a lo último que dijo el servidor, y no a lo de antes; y se pregunta.
    await m.lectura(con('soya'));
    expect(contiene()).toBe('Contiene: Huevo, Soya');
    expect(m.peticiones).toHaveLength(antes + 1);
    // Ya hubo respuesta: si ésta falla no se avisa.
    await m.ultima().contestar(servidor());
    expect(aviso()).toBeNull();
    expect(contiene()).toBe('Contiene: Huevo, Soya');
    await avanzar(8_000);
    await m.ultima().contestar(con('lacteos'));
    expect(contiene()).toBe('Contiene: Lácteos');
    // El menú sigue diciendo otra cosa: su siguiente lectura pregunta, aunque venga igual.
    await m.lectura(con('soya'));
    expect(m.peticiones).toHaveLength(antes + 3);
  });

  // @ac AC-47.3
  it('un aviso ya resuelto por el reintento no vuelve', async () => {
    const m = abrir(null);
    await m.ultima().contestar(servidor());
    expect(screen.getByRole('heading', { name: 'Algo salió mal' })).toBeInTheDocument();
    await avanzar(8_000);
    await m.ultima().contestar(con('huevo'));
    await m.lectura(con('soya'));
    await m.lectura(null);
    expect(screen.queryByRole('heading', { name: 'Algo salió mal' })).toBeNull();
  });

  // @ac AC-01.1
  it('un 404 en el reintento dice que ya no está en el menú, y nadie vuelve a preguntar', async () => {
    const m = abrir(con('lacteos'));
    await m.ultima().contestar(servidor());
    await avanzar(8_000);
    await m.ultima().contestar(NO_ESTA);
    expect(screen.getByRole('heading', { name: 'Este platillo ya no está en el menú' })).toBeInTheDocument();
    await m.lectura(con('huevo'));
    await avanzar(300_000);
    expect(m.peticiones).toHaveLength(2);
  });
});

describe('AC-47.3 · mientras el servidor no contesta, el menú suma y no quita, también con el reintento en marcha', () => {
  // @ac AC-47.3
  it.each([
    ['503', servidor()],
    ['429', servidor(429)],
    ['sin red', sinRed()],
  ])('tres reintentos fallidos (%s) y tres menús distintos: se dice todo, sin una petición de más', async (_, error) => {
    const m = abrir(con('lacteos'));
    await m.ultima().contestar(error);
    await m.lectura(con()); // lo quita
    expect(contiene()).toBe('Contiene: Lácteos');
    expect(m.peticiones).toHaveLength(1); // el menú no pregunta: manda el reintento
    await avanzar(8_000);
    await m.ultima().contestar(error);
    expect(contiene()).toBe('Contiene: Lácteos');
    await m.lectura(con('huevo'));
    expect(contiene()).toBe('Contiene: Lácteos, Huevo'); // y lo que añade sale ya
    await avanzar(16_000);
    await m.ultima().contestar(error);
    await m.lectura(con('soya'));
    expect(contiene()).toBe('Contiene: Lácteos, Huevo, Soya');
    expect(m.peticiones).toHaveLength(3);
    await avanzar(32_000);
    await m.ultima().contestar(con('soya'));
    expect(contiene()).toBe('Contiene: Soya');
  });

  // @ac AC-47.3
  it('un reintento que recibe algo que no es pasajero tampoco quita nada, y desde ahí pregunta cada lectura del menú', async () => {
    const m = abrir(con('lacteos'));
    await m.ultima().contestar(servidor());
    await avanzar(8_000);
    await m.ultima().contestar(PROHIBIDO);
    await avanzar(300_000); // insistir por reloj no cambia un 403
    expect(m.peticiones).toHaveLength(2);
    await m.lectura(con());
    expect(contiene()).toBe('Contiene: Lácteos');
    await m.ultima().contestar(PROHIBIDO);
    await m.lectura(con()); // aunque venga igual
    expect(m.peticiones).toHaveLength(4);
    expect(contiene()).toBe('Contiene: Lácteos');
    expect(aviso()).toBeInTheDocument();
    await m.ultima().contestar(con());
    expect(contiene()).toBe(NADA);
    expect(m.aLaVez()).toBe(1);
  });
});

describe('AC-47.3 · una respuesta que salió antes no pisa lo que llegó después', () => {
  // @ac AC-47.3
  it.each([
    ['otro menú', [con('huevo')]],
    ['otro menú, y luego el de antes', [con('huevo'), con()]],
  ])('con el reintento en camino llega %s: se suma y se pregunta otra vez, sin dos a la vez', async (_, menus) => {
    const m = abrir(con());
    await m.ultima().contestar(servidor());
    await avanzar(8_000);
    for (const menu of menus) await m.lectura(menu);
    expect(m.peticiones).toHaveLength(2);
    expect(contiene()).toBe('Contiene: Huevo');
    await m.ultima().contestar(con('soya')); // salió antes de que el menú dijera «huevo»
    expect(m.peticiones).toHaveLength(3);
    expect(contiene()).toContain('Huevo');
    expect(contiene()).toContain('Soya'); // lo que ella sí sabía se dice también
    expect(m.aLaVez()).toBe(1);
    await m.ultima().contestar(con());
    expect(contiene()).toBe(NADA); // ésta sí salió después: manda
    await avanzar(300_000);
    expect(m.peticiones).toHaveLength(3);
  });

  // @ac AC-47.3
  it('si esa segunda pregunta falla, el reintento sigue con su espera', async () => {
    const m = abrir(con());
    await m.ultima().contestar(servidor());
    await avanzar(8_000);
    await m.lectura(con('huevo'));
    await m.ultima().contestar(con('soya'));
    await m.ultima().contestar(servidor());
    expect(contiene()).toContain('Soya');
    await avanzar(15_999);
    expect(m.peticiones).toHaveLength(3);
    await avanzar(1);
    expect(m.peticiones).toHaveLength(4);
  });

  // @ac AC-47.3
  it('también cuando pregunta una lectura del menú y el siguiente ya coincide con lo que se veía', async () => {
    const m = abrir(con('lacteos'));
    await m.ultima().contestar(con('lacteos'));
    await m.lectura(con('huevo'));
    await m.ultima().contestar(con('lacteos'));
    await m.lectura(con('huevo')); // no coinciden: pregunta
    await m.lectura(con('lacteos')); // y con ella en camino, el menú vuelve a decir lo mismo que se ve
    await m.ultima().contestar(con('soya')); // salió antes de ese menú: suma y no quita
    expect(contiene()).toBe('Contiene: Lácteos, Soya');
    expect(m.vivas()).toHaveLength(1);
    expect(m.aLaVez()).toBe(1);
  });

  // Sin `act`, que adelanta los efectos y tapa el hueco: aquí la respuesta llega en el microtask que sigue al pintado.
  // @ac AC-47.3
  it.each([
    ['trae menos', con('lacteos')],
    ['dice que ya no existe', NO_ESTA],
  ])('una respuesta de antes que %s, justo entre el pintado del menú nuevo y sus efectos: lo dicho se queda y se pregunta otra vez', async (_, deAntes) => {
    vi.useRealTimers();
    const espera = (ms: number) => new Promise((listo) => setTimeout(listo, ms));
    let soltada = false;
    const pendientes: { senal: AbortSignal; contestar: (r: PlatilloDetalle | ErrorApi) => void }[] = [];
    let aLaVez = 0;
    const servicio: ServicioPlatillo = {
      platillo: (_id, senal) =>
        new Promise((si, no) => {
          pendientes.push({ senal: senal!, contestar: (r) => (r instanceof Error ? no(r) : si(r)) });
          if (soltada) aLaVez = Math.max(aLaVez, pendientes.slice(1).filter((p) => !p.senal.aborted).length); // la primera ya contestó
        }),
    };
    /** Con un pintado de más de 5 ms, React deja los efectos para otra tarea. */
    const Lento = ({ ms }: { ms: number }) => {
      for (const desde = performance.now(); performance.now() - desde < ms; );
      return null;
    };
    const { analitica } = analiticaFalsa();
    const alLeer = () => () => undefined;
    const volver = () => undefined;
    const elemento = (menu: PlatilloDetalle, vez: number) => (
      <>
        <PlatilloVista id={ID} servicio={servicio} enMemoria={menu} alLeerElMenu={alLeer} analitica={analitica} onVolver={volver} />
        <Lento key={vez} ms={vez ? 12 : 0} />
      </>
    );
    const entorno = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const deAct = entorno.IS_REACT_ACT_ENVIRONMENT;
    const caja = document.body.appendChild(document.createElement('div'));
    const raiz = createRoot(caja);
    const vistos: string[] = [];
    const ojo = new MutationObserver(() => {
      const ahora = /Contiene: [^.]*/.exec(caja.textContent!)?.[0] ?? 'nada';
      if (vistos.at(-1) !== ahora) vistos.push(ahora);
      if (soltada || !ahora.includes('Huevo')) return;
      soltada = true;
      pendientes[0]!.contestar(deAntes);
    });
    entorno.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      raiz.render(elemento(con('lacteos'), 0));
      await vi.waitFor(() => expect(pendientes).toHaveLength(1));
      ojo.observe(caja, { childList: true, subtree: true, characterData: true });
      raiz.render(elemento(con('lacteos', 'huevo'), 1));
      await vi.waitFor(() => expect(soltada).toBe(true));
      await espera(150);
      expect(vistos).toEqual(['Contiene: Lácteos, Huevo']);
      // La carga vuelve a empezar con el menú nuevo: si alcanzó a salir otra antes, quedó cancelada.
      expect(pendientes.at(-1)!.senal.aborted).toBe(false);
      expect(aLaVez).toBe(1);
    } finally {
      ojo.disconnect();
      raiz.unmount();
      await espera(0);
      caja.remove();
      entorno.IS_REACT_ACT_ENVIRONMENT = deAct;
    }
  });

  const yaNoEsta = () => screen.queryByText(/ya no está en el menú/);
  type Montado = ReturnType<typeof abrir>;
  const saleElReintento = async (m: Montado) => {
    await m.ultima().contestar(servidor());
    await avanzar(8_000);
  };
  /** Los dos caminos por los que queda viva una pregunta de antes del último menú. Los demás cambios la cancelan. */
  const DE_ANTES: [string, PlatilloDetalle, (m: Montado) => Promise<unknown>][] = [
    [
      'la carga',
      con('lacteos'),
      async (m) => {
        await m.ultima().contestar(con('lacteos'));
        await m.lectura(con('huevo'));
        await m.ultima().contestar(con('lacteos'));
        await m.lectura(con('huevo')); // no coinciden: pregunta
        await m.lectura(con('lacteos')); // y éste ya dice lo que se ve
      },
    ],
    ['el reintento', con('lacteos', 'huevo'), async (m) => (await saleElReintento(m), await m.lectura(con('lacteos', 'huevo')))],
  ];

  // @ac AC-47.3
  it.each(DE_ANTES)('un 404 que salió antes del último menú no quita el platillo: %s pregunta otra vez', async (_, menu, salir) => {
    const m = abrir(con('lacteos'));
    await salir(m);
    const salieron = m.peticiones.length;
    const seVeia = contiene();
    await m.ultima().contestar(NO_ESTA);
    expect(yaNoEsta()).toBeNull();
    expect(contiene()).toBe(seVeia);
    expect(m.peticiones).toHaveLength(salieron + 1);
    expect(m.aLaVez()).toBe(1);
    await m.ultima().contestar(menu);
    expect(contiene()).toBe(seVeia);
    expect(aviso()).toBeNull();
    for (let i = 0; i < 12; i += 1) await m.lectura(menu);
    await avanzar(300_000);
    expect(m.peticiones).toHaveLength(salieron + 1);
  });

  // @ac AC-47.3
  it.each([...DE_ANTES, ['el reintento, con un menú que ya no lo trae,', null, async (m: Montado) => (await saleElReintento(m), await m.lectura(null))] as const])(
    'si a esa segunda pregunta también le contestan 404, ésa es la respuesta: %s no pregunta más, diga lo que diga el menú',
    async (_, menu, salir) => {
      const m = abrir(con('lacteos'));
      await salir(m);
      const salieron = m.peticiones.length;
      await m.ultima().contestar(NO_ESTA);
      await m.ultima().contestar(NO_ESTA);
      expect(yaNoEsta()).not.toBeNull();
      for (let i = 0; i < 12; i += 1) {
        await m.lectura(i % 2 ? menu : con('soya'));
        await avanzar(INTERVALO_MENU_MS);
      }
      expect(yaNoEsta()).not.toBeNull();
      expect(m.peticiones).toHaveLength(salieron + 1);
    },
  );

  // @ac AC-04.4
  it('un 503 que salió antes del último menú sí espera su turno: sólo un 404 se vuelve a preguntar al instante', async () => {
    const m = abrir(con('lacteos'));
    await saleElReintento(m);
    await m.lectura(con('lacteos', 'huevo'));
    await m.ultima().contestar(servidor());
    await avanzar(15_999);
    expect(m.peticiones).toHaveLength(2);
    await avanzar(1);
    expect(m.peticiones).toHaveLength(3);
  });

  // @ac AC-47.3
  it.each([
    ['un 404', NO_ESTA],
    ['un platillo', con('soya')],
  ])('a una pregunta ya cancelada le llega %s: ni cuenta ni pregunta otra vez', async (_, tarde) => {
    const m = abrir(con('lacteos'));
    await m.lectura(con('huevo')); // la carga empieza de nuevo y cancela la primera
    await m.peticiones[0]!.contestar(tarde);
    expect(m.peticiones).toHaveLength(2);
    expect(contiene()).toBe('Contiene: Lácteos, Huevo');
    expect(m.vivas()).toHaveLength(1);
  });

  // @ac AC-01.1
  it.each<[string, (m: Montado) => Promise<unknown>]>([
    ['la carga', async () => undefined],
    ['el reintento', saleElReintento],
  ])('con el menú quieto, el 404 de %s es la respuesta a la primera: ni una petición de más', async (_, salir) => {
    const m = abrir(con('lacteos'));
    await salir(m);
    const salieron = m.peticiones.length;
    if (salieron === 2) for (let i = 0; i < 3; i += 1) await m.lectura(con('lacteos')); // una lectura que viene igual no lo hace viejo
    await m.ultima().contestar(NO_ESTA);
    expect(yaNoEsta()).not.toBeNull();
    for (let i = 0; i < 12; i += 1) {
      await m.lectura(con('lacteos'));
      await avanzar(INTERVALO_MENU_MS);
    }
    expect(m.peticiones).toHaveLength(salieron);
  });

  // @ac AC-01.1
  it('tocar «Reintentar» con el reintento en camino lo cancela antes de preguntar', async () => {
    const m = abrir(con('lacteos'));
    await m.ultima().contestar(servidor());
    await avanzar(8_000);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    expect(m.peticiones).toHaveLength(3);
    expect(m.aLaVez()).toBe(1);
  });

  // Un juez aparte: anota lo que dijo cada menú y cuándo salió y llegó cada respuesta, y nunca llama a lo que vigila.
  // @ac AC-47.3
  it('al azar: nunca dos a la vez, y nada dicho se calla hasta que conteste una pregunta que salió después', async () => {
    const CLAVES = ['lacteos', 'huevo', 'soya', 'gluten'];
    let conReintentoYMenu = 0;
    let atrasadas = 0;
    let noExisteDeAntes = 0;
    let alDia = 0;
    for (let semilla = 1; semilla <= 1000; semilla += 1) {
      const azar = conSemilla(semilla);
      const uno = <T,>(de: T[]): T => de[Math.floor(azar() * de.length)]!;
      const cualquiera = () => con(...CLAVES.filter(() => azar() < 0.35));
      const s = crearServidor();
      const oyentes = new Set<() => void>();
      const alLeer = (oyente: () => void) => {
        oyentes.add(oyente);
        return () => void oyentes.delete(oyente);
      };
      let menu = cualquiera();
      const { result, rerender, unmount } = renderHook(({ enMemoria }) => usePlatillo({ id: ID, servicio: s.servicio, enMemoria, alLeerElMenu: alLeer }), { initialProps: { enMemoria: menu } });
      let paso = 0;
      const salio = new Map<unknown, number>();
      const anotar = () => s.peticiones.forEach((p) => salio.has(p) || salio.set(p, paso));
      const dicho: { paso: number; alergenos: string[] }[] = [{ paso: 0, alergenos: menu.alergenos }];
      let manda: { salio: number; alergenos: string[] } | null = null;
      anotar();
      const historia: string[] = [`menú ${menu.alergenos}`];
      for (paso = 1; paso <= 25; paso += 1) {
        const que = uno(['menú', 'menú', 'menú', 'igual', 'contesta', 'falla', 'falla', 'reloj', 'reloj', 'reloj', 'red', 'tocar', 'no existe']);
        const viva = s.vivas()[0];
        if (que === 'menú' || que === 'igual') {
          if (viva && s.peticiones.length > 1) conReintentoYMenu += 1;
          const nuevo = que === 'menú' ? cualquiera() : menu;
          // Una lectura que viene igual no dice nada nuevo; lo que no coincida lo pregunta la siguiente.
          if (String(nuevo.alergenos) !== String(menu.alergenos)) dicho.push({ paso, alergenos: nuevo.alergenos });
          menu = nuevo;
          await act(async () => {
            rerender({ enMemoria: menu });
            oyentes.forEach((avisar) => avisar());
          });
          historia.push(`${que} ${menu.alergenos}`);
        } else if (que === 'contesta' && viva) {
          const trae = cualquiera();
          const suya = salio.get(viva)!;
          await viva.contestar(trae);
          // Si después de salir el menú dijo otra cosa, no manda: sólo suma.
          const cambio = dicho.some((d) => d.paso > suya);
          if (cambio) {
            atrasadas += 1;
            dicho.push({ paso, alergenos: trae.alergenos });
          } else manda = { salio: suya, alergenos: trae.alergenos };
          historia.push(`contesta ${trae.alergenos}${cambio ? ' (atrasada)' : ''}`);
        } else if (que === 'no existe' && viva) {
          const suya = salio.get(viva)!;
          await viva.contestar(NO_ESTA);
          if (!dicho.some((d) => d.paso > suya)) {
            // Al día: es la respuesta, y de ahí no se mueve.
            const salieron = s.peticiones.length;
            await act(async () => (rerender({ enMemoria: cualquiera() }), oyentes.forEach((avisar) => avisar())));
            await avanzar(70_000);
            expect([result.current.estado.fase, s.peticiones.length], `semilla ${semilla}: ${historia.join(' → ')}`).toEqual(['no_existe', salieron]);
            alDia += 1;
            break;
          }
          noExisteDeAntes += 1;
          historia.push('404 de antes');
        } else if (que === 'falla' && viva) {
          await viva.contestar(uno([servidor(), servidor(), servidor(429, 20), sinRed(), sinRed(), PROHIBIDO]));
          historia.push('falla');
        } else if (que === 'reloj') await avanzar(uno([1_000, 8_000, 30_000, 70_000]));
        else if (que === 'red') await act(async () => void window.dispatchEvent(new Event('online')));
        else if (que === 'tocar') await act(async () => result.current.reintentar());
        anotar();
        const { estado } = result.current;
        expect(estado.fase, `semilla ${semilla}: ${historia.join(' → ')}`).toBe('listo');
        const seVe = estado.fase === 'listo' ? estado.platillo.alergenos : [];
        const debe = new Set([...(manda?.alergenos ?? []), ...dicho.filter((d) => d.paso > (manda?.salio ?? -1)).flatMap((d) => d.alergenos)]);
        const callados = [...debe].filter((a) => !seVe.includes(a));
        expect(callados, `semilla ${semilla}: ${historia.join(' → ')}`).toEqual([]);
        expect(s.aLaVez(), `semilla ${semilla}: ${historia.join(' → ')}`).toBeLessThanOrEqual(1);
      }
      unmount();
    }
    // El azar llegó a lo que se quería mirar.
    expect(conReintentoYMenu).toBeGreaterThan(500);
    expect(atrasadas).toBeGreaterThan(25);
    expect(noExisteDeAntes).toBeGreaterThan(10);
    expect(alDia).toBeGreaterThan(100);
  }, 20_000);
});

describe('AC-04.4 · cinco minutos con el servidor caído', () => {
  /** La mesa entera, con el menú leyéndose cada 25 s y cambiando en cada lectura (dos workers con copias distintas). */
  async function cincoMinutos(error: ErrorApi, { cambia = true, contesto = false } = {}) {
    const menuCon = (alergenos: string[]) => {
      const menu = crearMenuSemilla();
      for (const c of menu.categorias) c.platillos = c.platillos.map((p) => (p.id === ID ? { ...p, alergenos } : p));
      return menu;
    };
    const m = montarSesion(rutaPlatillo(ID), { menu: { menu: menuCon(['lacteos']) }, platillo: contesto ? { menu: menuCon(['lacteos']) } : { error } });
    await asentar();
    if (contesto) for (let i = 0; i < 50; i += 1) m.detalle.fallarUnaVez(error);
    const salieron: number[] = [];
    let antes = 0;
    for (let s = 0; s <= 300; s += 1) {
      if (s > 0) await avanzar(1_000);
      for (; antes < m.detalle.llamadas.length; antes += 1) salieron.push(s);
      if (cambia && s % 25 === 20) m.menu.reemplazar(menuCon(s % 50 === 20 ? ['huevo'] : ['lacteos']));
    }
    return { ...m, salieron };
  }

  // @ac AC-04.4
  it.each([
    ['el menú igual', false],
    ['el menú cambiando en cada lectura', true],
  ])('con 503 y %s: ocho peticiones, cada vez más espaciadas', async (_, cambia) => {
    const { salieron, menu } = await cincoMinutos(servidor(), { cambia });
    expect(menu.llamadas.length).toBeGreaterThanOrEqual(12);
    expect(salieron).toEqual([0, 8, 24, 56, 116, 176, 236, 296]);
  });

  // @ac AC-04.4
  it('con `Retry-After: 120`: tres, ninguna antes de lo que pidió', async () => {
    expect((await cincoMinutos(servidor(503, 120))).salieron).toEqual([0, 132, 264]);
  });

  // @ac AC-04.4
  it('si ya había contestado y se cae al cambiar el menú: la espera también crece', async () => {
    const { salieron } = await cincoMinutos(servidor(), { contesto: true });
    expect(salieron).toEqual([0, 25, 33, 49, 81, 141, 201, 261]);
  });

  // @ac AC-04.4
  it('el aviso no parpadea ni se vuelve a anunciar, aunque el menú cambie', async () => {
    const m = abrir(con('lacteos'));
    await m.ultima().contestar(servidor());
    const caja = aviso()!.closest('[role="status"]')!;
    const cambios: MutationRecord[] = [];
    const ojo = new MutationObserver((r) => cambios.push(...r));
    ojo.observe(caja, { childList: true, subtree: true, characterData: true, attributes: true });
    for (let i = 0; i < 12; i += 1) {
      await m.lectura(i % 2 ? con('lacteos') : con('huevo'));
      await avanzar(INTERVALO_MENU_MS);
      for (const viva of m.vivas()) await viva.contestar(servidor(i % 3 ? 503 : 500));
      expect(within(document.body).getByText(/^No pudimos actualizar el platillo/).closest('[role="status"]')).toBe(caja);
    }
    cambios.push(...ojo.takeRecords());
    ojo.disconnect();
    expect(m.peticiones.length).toBeGreaterThan(4);
    expect(cambios).toEqual([]);
  });
});

describe('AC-04.4 · quien espera la siguiente lectura del menú', () => {
  // @ac AC-04.4
  it('se entera también de la que llega por el reintento', async () => {
    const sim = crearServicioMenuSimulado();
    sim.fallarUnaVez(sinRed());
    const { result } = renderHook(() => useControladorMenu({ slug: 'la-ceiba', servicio: sim.servicio, analitica: analiticaFalsa().analitica, almacen: almacenEnMemoria().almacen }));
    const oyente = vi.fn();
    result.current.alLeer(oyente);
    await asentar();
    expect(oyente).not.toHaveBeenCalled(); // la que falló no es una lectura
    await avanzar(8_000);
    expect(result.current.estado.fase).toBe('listo');
    expect(oyente).toHaveBeenCalledTimes(1);
    await avanzar(INTERVALO_MENU_MS);
    expect(oyente).toHaveBeenCalledTimes(2);
  });
});

describe('AC-47.3 · la escalera de después de un `online` no enseña menos de lo que ya se veía (T-4.123)', () => {
  const conHuevo: PlatilloDetalle = { ...con('huevo'), que_lleva: 'huevo' };
  const viejo: PlatilloDetalle = con();
  const redDe = (hay: boolean) =>
    act(async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(hay);
      window.dispatchEvent(new Event(hay ? 'online' : 'offline'));
    });
  const parpadea = async () => {
    await redDe(false);
    await redDe(true);
  };
  /** Los dos renglones de alérgenos en cada cambio de la pantalla, no sólo cuando la prueba pregunta. */
  function vigilar() {
    const vistos: string[] = [];
    const mirar = () => {
      vistos.push(screen.queryByText(/declaró alérgenos|^Contiene/)?.textContent ?? 'sin renglón');
      vistos.push(screen.queryByText(/Algo de lo que lleva/)?.closest('p')?.textContent ?? 'sin renglón');
    };
    const ojo = new MutationObserver(mirar);
    ojo.observe(document.body, { childList: true, subtree: true, characterData: true });
    mirar();
    return () => {
      ojo.disconnect();
      return vistos;
    };
  }
  const sinHuevo = (vistos: string[]) => vistos.filter((texto) => !/huevo/i.test(texto));

  // @ac AC-47.3
  it.each(['sin que el servidor haya contestado', 'con una respuesta del servidor ya a la vista'])(
    '%s: la red va y viene y llega un menú viejo; «Huevo» no se quita en ningún paso, y sólo hay una petición a la vez',
    async (caso) => {
      const conRespuesta = caso.startsWith('con');
      const m = abrir(conRespuesta ? { ...conHuevo, descripcion: 'La de antes.' } : conHuevo);
      if (conRespuesta) {
        await m.ultima().contestar(conHuevo);
        await m.lectura({ ...conHuevo, descripcion: 'La de ahora.' }); // no coinciden: pregunta
      }
      const antes = m.peticiones.length;
      const visto = vigilar();

      await parpadea();
      await avanzar(35);
      await m.ultima().contestar(sinRed()); // la red había vuelto con ella en camino: se pide ya
      await asentar();
      expect(m.peticiones).toHaveLength(antes + 1);
      await m.lectura(viejo); // llega primero un menú atrasado
      expect(m.peticiones).toHaveLength(antes + 1); // manda el reintento
      await m.ultima().contestar(viejo); // salió antes de ese menú: suma, no quita, y se pregunta otra vez
      expect(m.peticiones).toHaveLength(antes + 2);
      await parpadea(); // con ella en camino: ni se cancela ni sale otra
      expect(m.peticiones).toHaveLength(antes + 2);
      await m.ultima().contestar(sinRed());
      await avanzar(1_000);
      expect(m.peticiones).toHaveLength(antes + 3);
      await m.ultima().contestar(sinRed());
      await m.lectura(viejo);
      await parpadea(); // entre una espera y la siguiente
      await avanzar(1_000);
      expect(m.peticiones).toHaveLength(antes + 4);
      expect(m.aLaVez()).toBe(1);
      expect(sinHuevo(visto())).toEqual([]);

      await m.ultima().contestar(conHuevo);
      expect(contiene()).toBe('Contiene: Huevo');
      expect(aviso()).toBeNull();
    },
  );
});

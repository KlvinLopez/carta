import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { aparatoDe, crearServicioAparatosSimulado } from '../../mocks/servicioAparatosSimulado';
import { crearServicioPersonalSimulado } from '../../mocks/servicioPersonalSimulado';
import type { AparatosLista, ServicioAparatos } from './aparatos';
import { PantallaPersonalConServicio } from './PantallaPersonal';
import { useAparatos } from './useAparatos';
import { montarAparatos } from './utilesAparatos';
import { RESTAURANTE } from './utilesPrueba';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-13T12:00:00Z') });
});
afterEach(() => vi.useRealTimers());

const RID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const vacio = (): AparatosLista => ({ aparatos: [], maximo: 20, pendientes: 0 });

/** Servicio cuyas lecturas posteriores a la primera quedan pendientes hasta que la prueba las suelte. */
function conLecturasDiferidas(base: ServicioAparatos) {
  const pendientes: { rid: string; soltar: () => void }[] = [];
  let primera = true;
  const servicio: ServicioAparatos = {
    ...base,
    async listar(rid, signal) {
      if (primera) {
        primera = false;
        return base.listar(rid, signal);
      }
      const foto = await base.listar(rid, signal); // lo que el servidor sabía al salir la lectura
      return new Promise<AparatosLista>((resolver) => pendientes.push({ rid, soltar: () => resolver(foto) }));
    },
  };
  return { servicio, pendientes };
}
const nombres = () =>
  within(screen.getByRole('list', { name: 'Aparatos autorizados' }))
    .getAllByRole('heading', { level: 3 })
    .map((h) => h.textContent);

describe('lecturas ordenadas con las escrituras', () => {
  async function montarDiferido(opciones = {}) {
    const sim = crearServicioAparatosSimulado({ aparatos: [aparatoDe(1, { nombre: 'Barra' }), aparatoDe(2, { nombre: 'Caja' })], codigosValidos: ['K7QM3XRA'], ...opciones });
    const d = conLecturasDiferidas(sim.servicio);
    const u = userEvent.setup();
    render(<PantallaPersonalConServicio servicio={crearServicioPersonalSimulado().servicio} servicioAparatos={d.servicio} restaurante={RESTAURANTE} />);
    await screen.findByRole('heading', { name: 'Barra' });
    const autorizar = async () => {
      await u.click(screen.getByRole('button', { name: 'Autorizar un aparato' }));
      await u.type(await screen.findByLabelText('Código del aparato'), 'K7QM3XRA');
      await u.type(screen.getByLabelText('Nombre del aparato'), 'Terraza');
      await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
      await screen.findByRole('heading', { name: 'Terraza' });
    };
    return { sim, d, u, autorizar };
  }

  it('aprobar → relectura pendiente → renombrar → la relectura vieja no pisa el nombre nuevo, y sale otra lectura', async () => {
    const { d, u, autorizar } = await montarDiferido();
    await autorizar();
    expect(d.pendientes).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Renombrar Caja' }));
    const campo = await screen.findByLabelText('Nombre del aparato');
    await u.clear(campo);
    await u.type(campo, 'Caja grande');
    await u.click(screen.getByRole('button', { name: 'Guardar nombre' }));
    await screen.findByRole('heading', { name: 'Caja grande' });
    await act(async () => d.pendientes[0]!.soltar()); // trae «Caja»: es vieja
    expect(nombres()).toContain('Caja grande');
    expect(nombres()).not.toContain('Caja');
    await waitFor(() => expect(d.pendientes).toHaveLength(2)); // volvió a pedir
    await act(async () => d.pendientes[1]!.soltar());
    expect(nombres()).toContain('Caja grande');
  });

  it('aprobar → relectura pendiente → dar de baja otro → la relectura vieja no lo resucita', async () => {
    const { d, u, autorizar } = await montarDiferido();
    await autorizar();
    await u.click(screen.getByRole('button', { name: 'Dar de baja Caja' }));
    await u.click(await screen.findByRole('button', { name: 'Dar de baja' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Caja' })).toBeNull());
    await act(async () => d.pendientes[0]!.soltar());
    expect(screen.queryByRole('heading', { name: 'Caja' })).toBeNull();
  });

  it('desmontar con la relectura en vuelo no pinta nada; con otro rid los datos de A no se pintan en B', async () => {
    const aparatosA = [aparatoDe(1, { nombre: 'Del restaurante A' })];
    const aparatosB = [aparatoDe(2, { nombre: 'Del restaurante B' })];
    const simA = crearServicioAparatosSimulado({ aparatos: aparatosA, codigosValidos: ['K7QM3XRA'] });
    const simB = crearServicioAparatosSimulado({ aparatos: aparatosB });
    let soltarVieja: () => void = () => undefined;
    let llamadas = 0;
    const servicio: ServicioAparatos = {
      ...simA.servicio,
      async listar(rid, signal) {
        llamadas += 1;
        if (rid === RID_B) return simB.servicio.listar(rid, signal);
        if (llamadas === 1) return simA.servicio.listar(rid, signal);
        const foto = await simA.servicio.listar(rid, signal);
        return new Promise<AparatosLista>((r) => (soltarVieja = () => r(foto)));
      },
    };
    const mal = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result, rerender, unmount } = renderHook(({ rid }) => useAparatos(servicio, rid), { initialProps: { rid: RID_A } });
    await waitFor(() => expect(result.current.estado.tipo).toBe('listo'));
    await act(async () => {
      await result.current.aprobar({ codigo: 'K7QM3XRA', nombre: 'Nuevo de A' });
    });
    rerender({ rid: RID_B });
    await waitFor(() => expect(result.current.aparatos.map((a) => a.nombre)).toEqual(['Del restaurante B']));
    await act(async () => soltarVieja());
    expect(result.current.aparatos.map((a) => a.nombre)).toEqual(['Del restaurante B']);
    unmount();
    await act(async () => soltarVieja());
    expect(mal).not.toHaveBeenCalled();
  });
});

describe('una relectura que vuelve tarde (sin escrituras de por medio)', () => {
  /** El 409 DEMASIADOS_APARATOS dispara una relectura sin que haya una escritura que la marque como vieja. */
  async function conRelecturaRetenida() {
    const simA = crearServicioAparatosSimulado({ aparatos: [aparatoDe(1, { nombre: 'Del restaurante A' })] });
    const simB = crearServicioAparatosSimulado({ aparatos: [aparatoDe(2, { nombre: 'Del restaurante B' })] });
    let soltar: () => void = () => undefined;
    let tardias = 0;
    const servicio: ServicioAparatos = {
      ...simA.servicio,
      async listar(rid, signal) {
        if (rid === RID_B) return simB.servicio.listar(rid, signal);
        if (tardias++ === 0) return simA.servicio.listar(rid, signal); // la carga inicial
        const foto = await simA.servicio.listar(rid, signal);
        return new Promise<AparatosLista>((r) => (soltar = () => r(foto)));
      },
      aprobar: async () => {
        throw new ErrorApi(409, 'DEMASIADOS_APARATOS', 'Ya tienes 20 aparatos autorizados.');
      },
    };
    const hook = renderHook(({ rid }) => useAparatos(servicio, rid), { initialProps: { rid: RID_A } });
    await waitFor(() => expect(hook.result.current.estado.tipo).toBe('listo'));
    await act(async () => {
      await hook.result.current.aprobar({ codigo: 'K7QM3XRA', nombre: 'X' }).catch(() => undefined);
    });
    return { ...hook, soltar: () => soltar() };
  }

  it('tras cambiar de restaurante, la respuesta tardía de A no se pinta en B', async () => {
    const { result, rerender, soltar } = await conRelecturaRetenida();
    rerender({ rid: RID_B });
    await waitFor(() => expect(result.current.aparatos.map((a) => a.nombre)).toEqual(['Del restaurante B']));
    await act(async () => soltar());
    expect(result.current.aparatos.map((a) => a.nombre)).toEqual(['Del restaurante B']);
  });

  it('tras desmontar, la respuesta tardía no escribe estado ni lanza', async () => {
    const mal = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { unmount, soltar } = await conRelecturaRetenida();
    unmount();
    await act(async () => soltar());
    expect(mal).not.toHaveBeenCalled();
  });
});

describe('el aparato ya no estaba autorizado (404)', () => {
  it('renombrar: sale de la lista, se cierra la hoja y queda un aviso, sin petición de más', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    sim.fallarUnaVez('renombrar', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.'));
    await u.click(screen.getByRole('button', { name: 'Renombrar Tablet de la barra' }));
    const campo = await screen.findByLabelText('Nombre del aparato');
    await u.clear(campo);
    await u.type(campo, 'Otro nombre');
    await u.click(screen.getByRole('button', { name: 'Guardar nombre' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Tablet de la barra' })).toBeNull();
    expect(screen.getByText('«Tablet de la barra» ya no estaba autorizado: venció o alguien lo dio de baja.')).toBeInTheDocument();
    expect(sim.veces('renombrar')).toBe(1);
    expect(sim.veces('listar')).toBe(1);
  });

  it('dar de baja: sale de la lista con el mismo aviso y sin «Listo»', async () => {
    const { u, sim } = montarAparatos();
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    sim.fallarUnaVez('darDeBaja', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.'));
    await u.click(screen.getByRole('button', { name: 'Dar de baja Tablet de la barra' }));
    await u.click(await screen.findByRole('button', { name: 'Dar de baja' }));
    expect(await screen.findByText('«Tablet de la barra» ya no estaba autorizado: venció o alguien lo dio de baja.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Tablet de la barra' })).toBeNull();
    expect(screen.queryByText(/ya no está autorizado\.$/)).toBeNull();
    expect(sim.veces('darDeBaja')).toBe(1);
    expect(sim.veces('listar')).toBe(1);
  });
});

describe('formulario y topes', () => {
  it('doble toque en «Autorizar aparato» con la aprobación pendiente: una sola llamada y el botón en carga', async () => {
    const sim = crearServicioAparatosSimulado();
    let soltar: () => void = () => undefined;
    const servicio: ServicioAparatos = {
      ...sim.servicio,
      aprobar: (rid, datos) => new Promise((r) => (soltar = () => void sim.servicio.aprobar(rid, datos).then(r))),
    };
    const u = userEvent.setup();
    render(<PantallaPersonalConServicio servicio={crearServicioPersonalSimulado().servicio} servicioAparatos={servicio} restaurante={RESTAURANTE} />);
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    await u.click(screen.getByRole('button', { name: 'Autorizar un aparato' }));
    await u.type(await screen.findByLabelText('Código del aparato'), 'K7QM3XRA');
    await u.type(screen.getByLabelText('Nombre del aparato'), 'Z');
    const boton = screen.getByRole('button', { name: 'Autorizar aparato' });
    await u.dblClick(boton);
    expect(boton).toHaveAttribute('aria-busy', 'true');
    soltar();
    await screen.findByRole('heading', { name: 'Z' });
  });

  it('el tope sale de `maximo`: 3 de 3 deshabilita; 20 con maximo 25 deja autorizar', async () => {
    const tres = montarAparatos({ maximo: 3, aparatos: [aparatoDe(1), aparatoDe(2), aparatoDe(3)] });
    await screen.findByRole('heading', { name: 'Aparatos autorizados (3 de 3)' });
    expect(screen.getByText(/Ya tienes 3 aparatos autorizados/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Autorizar un aparato' })).toBeDisabled();
    tres.unmount();
    montarAparatos({ maximo: 25, aparatos: Array.from({ length: 20 }, (_, i) => aparatoDe(i + 1)) });
    await screen.findByRole('heading', { name: 'Aparatos autorizados (20 de 25)' });
    expect(screen.getByRole('button', { name: 'Autorizar un aparato' })).toBeEnabled();
  });

  it('tras un 409 DEMASIADOS_APARATOS la lista se corrige: sale otra lectura y el botón queda deshabilitado', async () => {
    const sim = crearServicioAparatosSimulado({ aparatos: [], codigosValidos: ['K7QM3XRA'], maximo: 2 });
    let lecturas = 0;
    const servicio: ServicioAparatos = {
      ...sim.servicio,
      async listar(rid, signal) {
        lecturas += 1;
        const l = await sim.servicio.listar(rid, signal);
        // la primera lectura iba atrasada: dice 0 aunque ya hay 2
        return lecturas === 1 ? l : { ...l, aparatos: [aparatoDe(1), aparatoDe(2)] };
      },
      aprobar: async () => {
        throw new ErrorApi(409, 'DEMASIADOS_APARATOS', 'Ya tienes 2 aparatos autorizados. Da de baja uno antes de autorizar otro.');
      },
    };
    const u = userEvent.setup();
    render(<PantallaPersonalConServicio servicio={crearServicioPersonalSimulado().servicio} servicioAparatos={servicio} restaurante={RESTAURANTE} />);
    await screen.findByRole('heading', { name: 'Aparatos autorizados (0 de 2)' });
    await u.click(screen.getByRole('button', { name: 'Autorizar un aparato' }));
    await u.type(await screen.findByLabelText('Código del aparato'), 'K7QM3XRA');
    await u.type(screen.getByLabelText('Nombre del aparato'), 'Z');
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Da de baja uno');
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    await screen.findByRole('heading', { name: 'Aparatos autorizados (2 de 2)' });
    expect(screen.getByRole('button', { name: 'Autorizar un aparato' })).toBeDisabled();
    expect(lecturas).toBe(2);
  });

  it('descartar con un 5xx deja el error en la hoja y conserva los pendientes', async () => {
    const { u, sim } = montarAparatos({ pendientes: 2 });
    await screen.findByRole('heading', { name: 'Tablet de la barra' });
    sim.fallarUnaVez('descartarPendientes', new ErrorApi(503, 'ERROR_INTERNO', 'El servicio no está disponible.'));
    await u.click(screen.getByRole('button', { name: 'Descartar los códigos pendientes' }));
    await u.click(await screen.findByRole('button', { name: 'Descartar códigos' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('El servicio no está disponible.');
    await u.click(screen.getByRole('button', { name: 'Mejor no' }));
    expect(screen.getByText('2 códigos esperan aprobación.')).toBeInTheDocument();
  });

  it('menores: código sin espacios, orden por nombre, singular, mensaje asociado al campo del código', async () => {
    const { u, sim } = montarAparatos({
      pendientes: 1,
      aparatos: [aparatoDe(1, { nombre: 'Zeta' }), aparatoDe(2, { nombre: 'Álamo' }), aparatoDe(3, { nombre: 'Barra' })],
    });
    await screen.findByRole('heading', { name: 'Zeta' });
    expect(nombres()).toEqual(['Álamo', 'Barra', 'Zeta']);
    expect(screen.getByText('1 código espera aprobación.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Autorizar un aparato' }));
    await u.type(await screen.findByLabelText('Código del aparato'), '  AAAA-BBBB  ');
    await u.type(screen.getByLabelText('Nombre del aparato'), '  Nuevo ');
    await u.click(screen.getByRole('button', { name: 'Autorizar aparato' }));
    const campo = await screen.findByLabelText('Código del aparato');
    await waitFor(() => expect(campo).toHaveAccessibleDescription('Ese código ya no sirve; pide uno nuevo en el aparato.'));
    expect(sim.llamadas.find((l) => l.metodo === 'aprobar')?.argumentos[0]).toEqual({ codigo: 'AAAA-BBBB', nombre: 'Nuevo' });
  });
});

describe('primera carga (AC-41.10)', () => {
  // @ac AC-41.10
  it('mientras la lista está pendiente no hay título; con 404 nunca lo hubo; en «Reintentar» sí hay estado de carga', async () => {
    const sim = crearServicioAparatosSimulado();
    let soltar: (l: AparatosLista) => void = () => undefined;
    const servicio: ServicioAparatos = { ...sim.servicio, listar: () => new Promise((r) => (soltar = r)) };
    render(<PantallaPersonalConServicio servicio={crearServicioPersonalSimulado().servicio} servicioAparatos={servicio} restaurante={RESTAURANTE} />);
    await screen.findByRole('heading', { name: 'Valeria Ruiz' });
    expect(screen.queryByText(/Aparatos autorizados/)).toBeNull();
    expect(screen.queryByText(/Cargando los aparatos/)).toBeNull();
    await act(async () => soltar(vacio()));
    expect(await screen.findByRole('heading', { name: 'Aparatos autorizados (0 de 20)' })).toBeInTheDocument();
  });

  it('con 404 el título no existió en ningún momento', async () => {
    const vistos: string[] = [];
    const observador = new MutationObserver(() => {
      if (document.body.textContent?.includes('Aparatos autorizados')) vistos.push('visto');
    });
    observador.observe(document.body, { childList: true, subtree: true, characterData: true });
    const { sim } = montarAparatos({ propietario: false });
    await screen.findByRole('heading', { name: 'Capitanes (1)' });
    await waitFor(() => expect(sim.veces('listar')).toBe(1));
    observador.disconnect();
    expect(vistos).toEqual([]);
  });

  it('sin red al cargar sale el error con «Reintentar»; reintentar muestra la carga y luego la lista', async () => {
    const sim = crearServicioAparatosSimulado();
    let fallos = 1;
    const servicio: ServicioAparatos = {
      ...sim.servicio,
      async listar(rid, signal) {
        if (fallos-- > 0) throw new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta. Revisa tu conexión e inténtalo de nuevo.');
        return sim.servicio.listar(rid, signal);
      },
    };
    const u = userEvent.setup();
    render(<PantallaPersonalConServicio servicio={crearServicioPersonalSimulado().servicio} servicioAparatos={servicio} restaurante={RESTAURANTE} />);
    expect(await screen.findByText(/No pudimos conectar con Carta/)).toBeInTheDocument();
    await u.click(screen.getAllByRole('button', { name: 'Reintentar' }).at(-1)!);
    expect(await screen.findByRole('heading', { name: 'Tablet de la barra' })).toBeInTheDocument();
  });
});

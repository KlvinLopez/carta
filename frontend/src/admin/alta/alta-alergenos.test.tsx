// T-4.84: la revisión del PDF trae marcado lo que la carta nombra y lo dice una sola vez; no se avanza con una marca sin ver ni
// con algo que se contradice (Spec 009, AC-47.8, .11 y .20). Las reglas, en `admin/menu/loEscrito.test.ts`.
import { readFileSync } from 'node:fs';

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioSimulado } from '../../mocks/servicioSimulado';
import { ESPERA_TRAS_CAMBIO_MS } from '../menu/useToquePegado';
import { AsistenteConServicio } from './Asistente';
import { aBorrador, aResultado, operaciones, type Borrador } from './borrador';
import PasoRevision from './PasoRevision';

type Leido = Parameters<typeof aBorrador>[0];
type PlatilloLeido = Leido['categorias'][number]['platillos'][number];

/** El reloj del teléfono, que las pruebas adelantan. */
let adelanto = 0;
beforeEach(() => {
  window.sessionStorage.clear();
  adelanto = 0;
  const real = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => real() + adelanto);
});
afterEach(() => vi.restoreAllMocks());
const pasaUnRato = () => void (adelanto += ESPERA_TRAS_CAMBIO_MS);

/** Lo que el lector contestó con el PDF de prueba, y una torta con sus rellenos como variantes. */
function laCeiba(): Leido {
  const grabada = JSON.parse(readFileSync('../tests/fixtures/menus/la-ceiba.respuesta.json', 'utf8')) as {
    content: { type: string; text?: string }[];
  };
  const leido = JSON.parse(grabada.content.find((b) => b.type === 'text')!.text!) as Leido;
  leido.categorias[1]!.platillos.push({
    nombre: 'Torta',
    descripcion: 'A la plancha',
    precio: 60,
    precio_confianza: 'alta',
    variantes: [
      { nombre: 'Camarón', precio: 65 },
      { nombre: 'Pollo', precio: 60 },
    ],
  });
  return leido;
}

const carta = (...platillos: Partial<PlatilloLeido>[]): Leido => ({
  moneda: 'MXN',
  categorias: [
    { nombre: 'Tacos', orden: 1, platillos: platillos.map((p, i) => ({ nombre: `Taco ${i + 1}`, precio: 30, precio_confianza: 'alta', ...p })) },
  ],
});

function montar(leido: Leido) {
  const u = userEvent.setup();
  const estado = { borrador: aBorrador(leido), continuar: vi.fn() };
  function Tabla() {
    const [b, setB] = useState(estado.borrador);
    estado.borrador = b;
    return <PasoRevision borrador={b} alCambiar={setB} alContinuar={estado.continuar} />;
  }
  const { unmount } = render(<Tabla />);
  return { u, estado, volver: () => (unmount(), void render(<Tabla />)) };
}

const fila = (nombre: string): HTMLElement =>
  screen.getAllByLabelText('Platillo').find((el) => (el as HTMLInputElement).value === nombre)!.closest('li')!;
const alergenos = (nombre: string) =>
  within(within(fila(nombre)).getByRole('list', { name: 'Alérgenos' }))
    .queryAllByRole('listitem')
    .map((li) => li.textContent!.replace('×', ''));
const avisos = (nombre: string) => within(fila(nombre)).getByRole('list', { name: `Avisos de los alérgenos de ${nombre}` });
const descripcion = (nombre: string) => within(fila(nombre)).getByLabelText('Descripción');
const continuar = () => screen.getByRole('button', { name: 'Continuar' });
const antes = () => screen.getByRole('group', { name: 'Antes de seguir' });
const respuestas = (b: Borrador) => aResultado(b).no_lo_lleva;

describe('T-4.84 · al llegar a la revisión', () => {
  // @ac AC-47.8
  it('los seis platillos de la carta de prueba ya vienen marcados, y un solo aviso lo dice arriba', () => {
    const { estado } = montar(laCeiba());
    expect(alergenos('Esquites con tuétano')).toEqual(['Huevo']);
    expect(alergenos('Sopa de tortilla')).toEqual(['Lácteos']);
    expect(alergenos('Pescado zarandeado')).toEqual(['Pescado']);
    expect(alergenos('Pastel de elote')).toEqual(['Lácteos']);
    expect(alergenos('Churros')).toEqual(['Lácteos']);
    expect(alergenos('Torta')).toEqual(['Mariscos']);
    expect(alergenos('Mole negro de Oaxaca')).toEqual([]);
    expect(
      screen.getByText(
        'Marcamos alérgenos en 6 platillos por lo que dice tu carta. Lo que tu carta no dice, no lo sabemos.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/^Marcamos .* porque/)).not.toBeInTheDocument();
    // Lo marcado se publica.
    const torta = aResultado(estado.borrador).categorias[1]!.platillos.at(-1)!;
    expect(torta.alergenos_sugeridos).toEqual(['mariscos']);
  });

  // @ac AC-47.8
  it('con esas marcas se sigue al primer toque, y sin ninguna no hay aviso', async () => {
    const { u, estado } = montar(carta({ descripcion: 'Con queso' }));
    expect(screen.getByText(/^Marcamos alérgenos en 1 platillo por lo que dice tu carta\./)).toBeVisible();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    expect(aBorrador(carta({ descripcion: 'Con sal' })).marcados).toBe(0);
  });

  // @ac AC-47.6 AC-47.8
  it('quitar una con la × vale como «No lo lleva» y viaja con el lugar de su platillo', async () => {
    const leido = laCeiba();
    // Una categoría vacía no se manda: los lugares se cuentan en lo que sale.
    leido.categorias.unshift({ nombre: 'Vacía', orden: 0, platillos: [] });
    const { u, estado } = montar(leido);
    await u.click(within(fila('Torta')).getByRole('button', { name: /Mariscos/ }));
    expect(alergenos('Torta')).toEqual([]);
    expect(respuestas(estado.borrador)).toEqual([{ alergeno: 'mariscos', trozo: 'Camarón', categoria: 1, platillo: 7 }]);
    const cuerpo = aResultado(estado.borrador);
    expect(cuerpo.categorias[1]!.platillos[7]!.nombre).toBe('Torta');
    // Cambiar otra cosa y salir del campo no la vuelve a marcar.
    await u.type(within(fila('Torta')).getByLabelText('Precio'), '5');
    await u.tab();
    expect(alergenos('Torta')).toEqual([]);
  });
});

describe('T-4.84 · al editar en la revisión', () => {
  // @ac AC-47.5
  it('al salir del campo marca, dice por qué en su fila y ofrece «No lo lleva»', async () => {
    const { u, estado } = montar(carta({}, { descripcion: 'Con sal' }));
    await u.type(descripcion('Taco 2'), ' y mayonesa');
    expect(avisos('Taco 2')).toBeEmptyDOMElement();
    await u.tab();
    expect(alergenos('Taco 2')).toEqual(['Huevo']);
    expect(avisos('Taco 2')).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
    expect(avisos('Taco 1')).toBeEmptyDOMElement();
    pasaUnRato();
    await u.click(within(fila('Taco 2')).getByRole('button', { name: 'No lo lleva: Huevo, Taco 2' }));
    expect(alergenos('Taco 2')).toEqual([]);
    expect(respuestas(estado.borrador)).toEqual([{ alergeno: 'huevo', trozo: 'Con sal y mayonesa', categoria: 0, platillo: 1 }]);
  });

  // @ac AC-47.8
  it('también por el nombre de una variante', async () => {
    const { u } = montar(carta({ variantes: [{ nombre: 'Pollo', precio: 30 }] }));
    const variante = within(fila('Taco 1')).getByLabelText('Variante');
    await u.clear(variante);
    await u.type(variante, 'Camarón');
    await u.tab();
    expect(alergenos('Taco 1')).toEqual(['Mariscos']);
  });
});

describe('T-4.84 · «Continuar»', () => {
  // @ac AC-47.20
  it('con una marca que aparece con ese toque no avanza: la enseña junto al botón; uno pegado no cuenta y el siguiente sí', async () => {
    const { u, estado } = montar(carta({}, {}));
    await u.type(descripcion('Taco 1'), 'mayonesa');
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(antes()).toHaveTextContent('En «Taco 1»');
    expect(antes()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
    expect(within(antes()).getByRole('alert')).toHaveTextContent('mira lo que marcamos arriba y vuelve a tocar');
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    expect(aResultado(estado.borrador).categorias[0]!.platillos[0]!.alergenos_sugeridos).toEqual(['huevo']);
  });

  // @ac AC-47.20
  it('una marca que nació fuera de la vista se enseña aunque su fila la diga; la que se vio, no estorba', async () => {
    const { u, estado } = montar(carta({}, {}));
    const caja = vi.spyOn(HTMLUListElement.prototype, 'getBoundingClientRect');
    caja.mockReturnValue({ top: -400, bottom: -350 } as DOMRect);
    await u.type(descripcion('Taco 1'), 'mayonesa');
    await u.tab();
    caja.mockReturnValue({ top: 100, bottom: 150 } as DOMRect);
    await u.type(descripcion('Taco 2'), 'queso');
    await u.tab();
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(antes()).toHaveTextContent('En «Taco 1»');
    expect(antes()).not.toHaveTextContent('Taco 2');
  });

  // @ac AC-47.20
  it('si faltaba corregir otra cosa, la marca se enseña también: el siguiente toque no la da por vista', async () => {
    const { u, estado } = montar(carta({ precio: null, precio_confianza: 'baja' }, {}));
    await u.type(descripcion('Taco 2'), 'mayonesa');
    await u.click(continuar());
    expect(screen.getByText(/Antes de seguir, corrige 1 detalle/)).toBeVisible();
    expect(antes()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
    pasaUnRato();
    await u.type(within(fila('Taco 1')).getByLabelText('Precio'), '30');
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-47.20
  it('con el teclado lleva el foco a lo que marcó, y al volver de confirmar no se pregunta otra vez', async () => {
    const { u, estado, volver } = montar(carta({}));
    vi.spyOn(HTMLUListElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: -400, bottom: -350 } as DOMRect);
    await u.type(descripcion('Taco 1'), 'mayonesa');
    continuar().focus();
    pasaUnRato();
    await u.keyboard('{Enter}');
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(antes()).toHaveFocus();
    pasaUnRato();
    continuar().focus();
    await u.keyboard('{Enter}');
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    volver();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(2);
  });

  // @ac AC-47.20
  it('contestar «No lo lleva» encima del botón vale igual', async () => {
    const { u, estado } = montar(carta({}));
    await u.type(descripcion('Taco 1'), 'mayonesa');
    await u.click(continuar());
    const no = within(antes()).getByRole('button', { name: /^No lo lleva: Huevo/ });
    await u.click(no); // el segundo toque de un doble toque
    expect(alergenos('Taco 1')).toEqual(['Huevo']);
    pasaUnRato();
    await u.click(no);
    expect(alergenos('Taco 1')).toEqual([]);
    expect(screen.queryByRole('group', { name: 'Antes de seguir' })).not.toBeInTheDocument();
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    expect(respuestas(estado.borrador)).toHaveLength(1);
  });

  // @ac AC-47.11
  it.each([
    ['Lleva huevo', ['huevo'], ['picante'], 0],
    ['Es vegano', [], ['vegano', 'picante'], 1],
  ])('lo que se contradice no avanza hasta escoger «%s»', async (boton, conAlergenos, conEtiquetas, contestadas) => {
    const { u, estado } = montar(carta({ descripcion: 'Elote', etiquetas_sugeridas: ['vegano', 'picante'] }));
    await u.type(descripcion('Taco 1'), ' con mayonesa');
    await u.click(continuar());
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(antes()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa", pero tiene la etiqueta «Vegano». ¿Qué es cierto?');
    expect(within(antes()).getByRole('alert')).toHaveTextContent('escoge arriba qué es cierto');
    pasaUnRato();
    await u.click(within(antes()).getByRole('button', { name: new RegExp(`^${boton}`) }));
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    const enviado = aResultado(estado.borrador);
    expect(enviado.categorias[0]!.platillos[0]).toMatchObject({ alergenos_sugeridos: conAlergenos, etiquetas_sugeridas: conEtiquetas });
    expect(enviado.no_lo_lleva ?? []).toHaveLength(contestadas);
  });

  // @ac AC-47.11
  it('si la carta ya se contradice, se dice en su fila desde el principio y no se avanza', async () => {
    const { u, estado } = montar(carta({ descripcion: 'Con queso', etiquetas_sugeridas: ['vegano'] }));
    expect(avisos('Taco 1')).toHaveTextContent('Marcamos Lácteos porque dice "queso", pero tiene la etiqueta «Vegano».');
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    pasaUnRato();
    await u.click(within(fila('Taco 1')).getByRole('button', { name: 'Es vegano: Taco 1' }));
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-47.11
  it('una etiqueta escrita sin «Agregar» también cuenta', async () => {
    const { u, estado } = montar(carta({ descripcion: 'Con queso' }));
    await u.type(within(fila('Taco 1')).getByRole('textbox', { name: 'Etiquetas' }), 'vegano');
    await u.click(continuar());
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(antes()).toHaveTextContent('pero tiene la etiqueta «Vegano»');
  });
});

describe('T-4.84 · al confirmar', () => {
  // @ac AC-47.6 AC-47.8
  it('viajan los «No lo lleva», y un fallo que no es el de la carta borrada no los pierde', async () => {
    const sim = crearServicioSimulado({ consultasAntesDeTerminar: 0, resultado: carta({ descripcion: 'Con queso' }, { descripcion: 'Con sal' }) as never });
    const u = userEvent.setup();
    render(
      <MemoryRouter>
        <AsistenteConServicio servicio={sim.servicio} />
      </MemoryRouter>,
    );
    await u.type(screen.getByLabelText('Nombre del restaurante'), 'Taquería El Paso');
    await u.click(screen.getByRole('button', { name: 'Continuar' }));
    await u.upload(await screen.findByLabelText('Elegir archivo'), new File(['%PDF-1.4 x'], 'c.pdf', { type: 'application/pdf' }));
    await u.click(await screen.findByRole('button', { name: 'Subir y leer mi carta' }));
    await u.click(await screen.findByRole('button', { name: 'Revisar mi carta' }, { timeout: 10_000 }));
    await screen.findByRole('heading', { name: 'Revisa tu carta' });
    await u.click(within(fila('Taco 1')).getByRole('button', { name: /Lácteos/ }));
    await u.click(continuar());
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.'));
    const confirmar = await screen.findByRole('button', { name: 'Confirmar y crear mi menú' });
    await u.click(confirmar);
    await screen.findByText('No encontramos lo que buscas.');
    await u.click(confirmar);
    await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' });
    const [, cuerpo] = sim.ultima('confirmarImportacion')!.argumentos as [string, ReturnType<typeof aResultado>];
    expect(cuerpo.no_lo_lleva).toEqual([{ alergeno: 'lacteos', trozo: 'Con queso', categoria: 0, platillo: 0 }]);
  }, 20_000);
});

describe('T-4.84 · el borrador', () => {
  it('salir de un campo sin nada que marcar deja el mismo borrador: no se repinta', () => {
    const b = aBorrador(laCeiba());
    expect(operaciones.revisarTodo(b)).toBe(b);
    expect(operaciones.revisarAlergenos(b, b.categorias[0]!.platillos[0]!.clave)).toBe(b);
  });

  // @ac AC-47.6
  it('no manda más respuestas de las que admite el servidor', () => {
    const muchos = carta(...Array.from({ length: 450 }, () => ({ descripcion: 'queso, huevo, camarón, salmón, soya, nuez, cacahuate, ajonjolí, pan, mostaza, apio, lupino' })));
    let b = aBorrador(muchos);
    for (const p of b.categorias[0]!.platillos) b = operaciones.cambiarAlergenos(b, p.clave, []);
    const todas = b.categorias[0]!.platillos.reduce((n, p) => n + p.noLoLleva.length, 0);
    expect(todas).toBeGreaterThan(5000);
    expect(respuestas(b)).toHaveLength(5000);
  });
});

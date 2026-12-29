// T-4.84: la revisión del PDF trae marcado lo que la carta nombra y lo dice una sola vez; no se avanza con una marca sin ver ni
// con algo que se contradice (Spec 009, AC-47.8, .11 y .20). Las reglas, en `admin/menu/loEscrito.test.ts`.
import { readFileSync } from 'node:fs';

import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import openapi from '../../mocks/openapi.json';
import { crearServicioSimulado } from '../../mocks/servicioSimulado';
import { contradicciones, preguntasDe } from '../menu/loEscrito';
import TEXTOS from '../menu/textosDePrueba.json';
import { pararElReloj } from '../menu/utilesPrueba';
import { AsistenteConServicio } from './Asistente';
import { aBorrador, aResultado, operaciones, validar, type Borrador } from './borrador';
import PasoRevision from './PasoRevision';
import { descripcionPublicada } from './publicada';
import { TOPES } from './tipos';
import CASOS from './variantesDePrueba.json';

type Leido = Parameters<typeof aBorrador>[0];
type PlatilloLeido = Leido['categorias'][number]['platillos'][number];

let avanzar: (ms: number) => void;
beforeEach(() => {
  window.sessionStorage.clear();
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());
/** Los 600 ms escritos: con la constante importada, cambiarla no se notaría. */
const pasaUnRato = () => avanzar(600);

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
    expect(respuestas(estado.borrador)).toEqual([{ alergeno: 'mariscos', trozo: 'Camarón $65', categoria: 1, platillo: 7 }]);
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

describe('T-4.82 · las variantes se leen como se publican', () => {
  const primero = (b: Borrador) => b.categorias[0]!.platillos[0]!;
  const conVariantes = (...variantes: [nombre: string, precio: number][]) =>
    aBorrador(carta({ descripcion: '', variantes: variantes.map(([nombre, precio]) => ({ nombre, precio })) }));
  /** Lo que Menú preguntaría de ese platillo ya publicado, tal como lo deja la revisión. */
  const preguntaMenu = (b: Borrador, publicada: string) => {
    const { nombre, alergenos_sugeridos: alergenos = [] } = aResultado(b).categorias[0]!.platillos[0]!;
    const suyas = (respuestas(b) ?? []).map(({ alergeno, trozo }) => ({ alergeno, trozo }));
    return preguntasDe({ nombre, descripcion: publicada, que_lleva: null, alergenos, etiquetas: [], no_lo_lleva: suyas }).map((x) => x.alergeno);
  };

  // @ac AC-47.8
  it.each(CASOS)('el texto que se lee es el que publica el servidor: $publicada', ({ descripcion, variantes, publicada }) => {
    expect(descripcionPublicada(descripcion, (variantes as [string, number][]).map(([nombre, precio]) => ({ nombre, precio })))).toBe(publicada);
  });

  // @ac AC-47.8
  it.each<[variante: string, publicada: string, marcados: string[]]>([
    ['Sin mayonesa', 'Chica $60 · Sin mayonesa $50', ['huevo']],
    ['Con leche de almendra', 'Chica $60 · Con leche de almendra $50', ['lacteos', 'frutos_secos']],
    ['Camarón', 'Chica $60 · Camarón $50', ['mariscos']],
  ])('«%s»: la revisión marca lo que Menú preguntaría, y Menú ya no pregunta nada', (variante, publicada, marcados) => {
    const b = conVariantes(['Chica', 60], [variante, 50]);
    expect([...primero(b).alergenos].sort()).toEqual([...marcados].sort());
    expect(preguntaMenu(b, publicada)).toEqual([]);
    // Y lo contestado en la revisión tampoco se vuelve a preguntar.
    const contestado = operaciones.cambiarAlergenos(b, primero(b).clave, []);
    expect(primero(contestado).alergenos).toEqual([]);
    expect(preguntaMenu(contestado, publicada)).toEqual([]);
  });

  // @ac AC-47.6 AC-47.8
  it.each(['', 'x', '0', '5', '1250', '1250,50', '99999999,99'])('cambiar un precio («%s») después de contestar no pierde la respuesta', (precio) => {
    for (const variante of ['Sin mayonesa', 'Con leche de almendra', 'Pan con queso, crema o mantequilla']) {
      let b = conVariantes(['Chica', 60], [variante, 50], ['Con huevo', 70]);
      const { clave } = primero(b);
      expect(primero(b).alergenos.length).toBeGreaterThan(0);
      b = operaciones.cambiarAlergenos(b, clave, []);
      const antes = primero(b).noLoLleva;
      b = operaciones.editarPlatillo(b, clave, { variantes: primero(b).variantes.map((v) => ({ ...v, precio })) });
      b = operaciones.revisarTodo(operaciones.revisarAlergenos(b, clave));
      expect(primero(b).alergenos).toEqual([]);
      expect(primero(b).noLoLleva).toEqual(antes);
    }
  });

  // @ac AC-47.8
  it('lo que no cabrá al publicar también se marca: lo dice la carta', () => {
    const b = aBorrador(carta({ descripcion: 'a'.repeat(995), variantes: [{ nombre: 'Con camarón', precio: 60 }] }));
    expect(primero(b).alergenos).toEqual(['mariscos']);
  });
});

describe('T-4.84 · una marca que el dueño escribe a mano ya es suya', () => {
  // @ac AC-47.5 AC-47.8
  it('también la que se marcó al leer la carta: no se va al cambiar el texto', async () => {
    const { u } = montar(carta({ descripcion: 'Con mayonesa' }, { descripcion: 'Con mayonesa' }));
    const chip = within(fila('Taco 1')).getByRole('textbox', { name: 'Alérgenos' });
    await u.type(chip, 'huevo{Enter}');
    for (const taco of ['Taco 1', 'Taco 2']) {
      await u.clear(descripcion(taco));
      await u.type(descripcion(taco), 'Con aderezo de la casa');
      await u.tab();
    }
    expect(alergenos('Taco 1')).toEqual(['Huevo']);
    expect(alergenos('Taco 2')).toEqual([]);
  });

  // @ac AC-47.5
  it('y si quedó escrita sin «Agregar» al seguir', async () => {
    const { u, estado, volver } = montar(carta({ descripcion: 'Con mayonesa' }));
    await u.type(within(fila('Taco 1')).getByRole('textbox', { name: 'Alérgenos' }), 'huevo');
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    volver();
    await u.clear(descripcion('Taco 1'));
    await u.tab();
    expect(alergenos('Taco 1')).toEqual(['Huevo']);
  });
});

describe('T-4.84 · sin lugar para otra marca', () => {
  const FALTA = 'Ya hay 30 alérgenos y falta marcar Huevo: quita uno que no lleve.';
  const llenos = (n: number) => Array.from({ length: n }, (_, i) => `cosa_${i}`);

  // @ac AC-47.8 AC-47.20
  it('no se sigue: lo dice en su fila, como el editor; al quitar uno, la marca se enseña y se sigue', async () => {
    const { u, estado } = montar(carta({ descripcion: 'Con mayonesa', alergenos_sugeridos: llenos(30) }));
    expect(within(fila('Taco 1')).getByRole('alert')).toHaveTextContent(FALTA);
    await u.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(screen.getByText(/Antes de seguir, corrige 1 detalle/)).toBeVisible();
    await u.click(within(fila('Taco 1')).getByRole('button', { name: /Quitar Cosa 7 / }));
    expect(within(fila('Taco 1')).queryByRole('alert')).not.toBeInTheDocument();
    pasaUnRato();
    await u.click(continuar());
    expect(antes()).toHaveTextContent('Marcamos Huevo');
    pasaUnRato();
    await u.click(continuar());
    expect(estado.continuar).toHaveBeenCalledTimes(1);
    expect(alergenos('Taco 1')).toHaveLength(30);
    expect(alergenos('Taco 1')).toContain('Huevo');
  });

  // @ac AC-47.20
  it('ni aunque lo último que cupo se escribiera sin «Agregar»', async () => {
    const { u, estado } = montar(carta({ alergenos_sugeridos: llenos(29) }));
    await u.type(within(fila('Taco 1')).getByRole('textbox', { name: 'Alérgenos' }), 'soya');
    // Con el cursor todavía en el campo no se ha revisado nada.
    fireEvent.change(descripcion('Taco 1'), { target: { value: 'Con mayonesa' } });
    fireEvent.click(continuar());
    expect(estado.continuar).not.toHaveBeenCalled();
    expect(within(fila('Taco 1')).getByRole('alert')).toHaveTextContent(FALTA);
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
    avanzar(599);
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
  /** Hasta «Confirmar», con Lácteos quitado del primer platillo y «Taco 2» con otro nombre. */
  async function hastaConfirmar() {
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
    await u.type(within(fila('Taco 2')).getByLabelText('Platillo'), ' corregido');
    await u.click(continuar());
    const confirmar = await screen.findByRole('button', { name: 'Confirmar y crear mi menú' });
    const enviadas = () =>
      sim.llamadas.filter((l) => l.metodo === 'confirmarImportacion').map((l) => l.argumentos.at(-1) as ReturnType<typeof aResultado>);
    return { sim, u, confirmar, enviadas };
  }
  const LA_MIA = [{ alergeno: 'lacteos', trozo: 'Con queso', categoria: 0, platillo: 0 }];

  // @ac AC-47.6 AC-47.8
  it('viajan los «No lo lleva», y un fallo que no es el de la carta borrada no los pierde', async () => {
    const { sim, u, confirmar, enviadas } = await hastaConfirmar();
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.'));
    await u.click(confirmar);
    await screen.findByText('No encontramos lo que buscas.');
    await u.click(confirmar);
    await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' });
    expect(enviadas().at(-1)!.no_lo_lleva).toEqual(LA_MIA);
  }, 20_000);

  // @ac AC-47.6
  it('tras una marcha atrás el servidor no conoce la clave: la carta corregida se crea sin ella', async () => {
    const { sim, u, confirmar, enviadas } = await hastaConfirmar();
    const errores = [{ campo: 'body.no_lo_lleva', mensaje: 'Extra inputs are not permitted', tipo: 'extra_forbidden' }];
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.', { errores }));
    await u.click(confirmar);
    await screen.findByRole('heading', { name: '¿Cuántas mesas tienes?' });
    const [primera, segunda, ...mas] = enviadas();
    expect(mas).toEqual([]);
    expect(primera!.no_lo_lleva).toEqual(LA_MIA);
    expect(segunda).toEqual({ ...primera, no_lo_lleva: undefined });
    expect(segunda!.categorias[0]!.platillos.map((p) => [p.nombre, p.alergenos_sugeridos])).toEqual([['Taco 1', []], ['Taco 2 corregido', []]]);
  }, 20_000);

  // @ac AC-47.6
  it('otro 422 se dice, y al volver sigue todo lo corregido', async () => {
    const { sim, u, confirmar, enviadas } = await hastaConfirmar();
    const errores = [{ campo: 'body.categorias.0.nombre', mensaje: 'x', tipo: 'string_too_long' }];
    sim.fallarUnaVez('confirmarImportacion', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.', { errores }));
    await u.click(confirmar);
    await screen.findByText('Revisa los datos.');
    expect(enviadas()).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Seguir editando' }));
    expect(alergenos('Taco 1')).toEqual([]);
    expect(fila('Taco 2 corregido')).toBeVisible();
  }, 20_000);
});

describe('T-4.84 · el borrador', () => {
  const primero = (b: Borrador) => b.categorias[0]!.platillos[0]!;

  // @ac AC-47.8
  it('lee y manda cada texto como se va a guardar: un carácter raro no cuesta la carta ni calla un alérgeno', () => {
    for (const { escrito, nombre, texto } of TEXTOS.filter((t) => t.nombre !== null)) {
      const leida = carta({ nombre: escrito, descripcion: escrito, variantes: [{ nombre: escrito, precio: 1 }] });
      leida.categorias[0]!.nombre = escrito;
      const [categoria] = aResultado(aBorrador(leida)).categorias;
      expect([categoria!.nombre, categoria!.platillos[0]!.nombre, categoria!.platillos[0]!.variantes![0]!.nombre]).toEqual([nombre, nombre, nombre]);
      expect(categoria!.platillos[0]!.descripcion).toBe(texto);
    }
    for (const donde of ['nombre', 'descripcion']) {
      const b = aBorrador(carta({ [donde]: 'pan\tcon que\u0007so' }));
      expect(b.categorias[0]!.platillos[0]!.alergenos).toEqual(['gluten', 'lacteos']);
    }
    // Sólo con caracteres que no se guardan, no hay nombre.
    expect(validar(aBorrador(carta({ nombre: '\u0007\t' }))).map((p) => p.mensaje)).toEqual(['Ponle nombre al platillo.']);
  });

  // @ac AC-47.8
  it('marca también lo que nombra el nombre del platillo', () => {
    expect(primero(aBorrador(carta({ nombre: 'Camarones al ajillo' }))).alergenos).toEqual(['mariscos']);
  });

  // @ac AC-47.8
  it('«en N platillos» cuenta platillos, no marcas', () => {
    expect(aBorrador(carta({ descripcion: 'queso y huevo' }, { descripcion: 'sal' })).marcados).toBe(1);
  });

  // @ac AC-47.11
  it('«Lleva huevo» hace suya la marca: no se va aunque cambie el texto', () => {
    let b = aBorrador(carta({ descripcion: 'mayonesa', etiquetas_sugeridas: ['vegano'] }));
    const { clave, alergenos: marcados, etiquetas } = primero(b);
    b = operaciones.escoger(b, clave, contradicciones(marcados, etiquetas)[0]!, true);
    b = operaciones.revisarAlergenos(operaciones.editarPlatillo(b, clave, { descripcion: 'sal' }), clave);
    expect(primero(b).alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.6
  it('el servidor simulado tampoco confirma una respuesta que no dice de qué platillo es', async () => {
    const { servicio } = crearServicioSimulado({ consultasAntesDeTerminar: 0 });
    const { id } = await servicio.subirCarta('r', new File(['%PDF-1.4 x'], 'c.pdf', { type: 'application/pdf' }));
    await servicio.consultarImportacion('r', id);
    const cuerpo = aResultado(aBorrador(carta({})));
    const respuesta = (categoria: number, platillo: number) => ({ alergeno: 'huevo', trozo: 'x', categoria, platillo });
    for (const mala of [respuesta(1, 0), respuesta(0, 1)]) {
      const intento = servicio.confirmarImportacion('r', id, { ...cuerpo, no_lo_lleva: [respuesta(0, 0), mala] });
      const errores = [expect.objectContaining({ campo: 'body.no_lo_lleva.1', tipo: 'respuesta_sin_platillo' })];
      await expect(intento).rejects.toMatchObject({ estado: 422, detalles: { errores } });
    }
    expect(await servicio.confirmarImportacion('r', id, { ...cuerpo, no_lo_lleva: [respuesta(0, 0)] })).toMatchObject({ estado: 'confirmado' });
  });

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
    expect(openapi.components.schemas.ConfirmarImportacion.properties.no_lo_lleva.maxItems).toBe(TOPES.noLoLlevaPorCarta);
  });
});

// T-4.76: lo escrito en alérgenos o etiquetas sin tocar «Agregar» no se pierde en ninguna salida del editor.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { platilloDe } from '../../mocks/servicioMenuSimulado';
import { montarMenu } from './utilesPrueba';

type M = Awaited<ReturnType<typeof abrir>>;

/** La pantalla con la hoja de edición de «Pastor» (sin alérgenos) o de un platillo nuevo. */
async function abrir(nombre: 'Pastor' | null = 'Pastor') {
  const m = montarMenu();
  await screen.findByRole('heading', { name: /^Tacos/ });
  await m.u.click(screen.getByRole('button', { name: nombre ? `Editar ${nombre}` : 'Agregar platillo' }));
  await screen.findByRole('dialog');
  return m;
}
const hoja = () => screen.getByRole('dialog');
const campo = (nombre: 'Alérgenos' | 'Etiquetas') => within(hoja()).getByRole('textbox', { name: nombre });
const chips = (nombre: 'Alérgenos' | 'Etiquetas') =>
  within(within(hoja()).getByRole('list', { name: nombre }))
    .queryAllByRole('listitem')
    .map((li) => li.textContent!.replace('×', ''));
const guardar = (m: M) => m.u.click(within(hoja()).getByRole('button', { name: 'Guardar cambios' }));
const cambios = (m: M) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos[1] as Record<string, unknown>);
const cerrada = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

describe('T-4.76 · guardar', () => {
  // @ac AC-16.1
  it('«cacahuate» sin Enter se guarda con el platillo', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), 'cacahuate');
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([{ alergenos: ['cacahuate'] }]);
  });

  // @ac AC-16.1
  it('en un platillo nuevo cuentan los dos campos, también con varios a la vez', async () => {
    const m = await abrir(null);
    await m.u.type(within(hoja()).getByRole('textbox', { name: 'Nombre' }), 'Gringa');
    await m.u.type(within(hoja()).getByRole('textbox', { name: 'Precio' }), '85');
    await m.u.type(campo('Alérgenos'), 'Lácteos; maní');
    await m.u.type(campo('Etiquetas'), 'Sin gluten');
    await m.u.click(within(hoja()).getByRole('button', { name: 'Agregar platillo' }));
    await cerrada();
    const [, cuerpo] = m.sim.llamadasDe('crearPlatillo')[0]!.argumentos as [string, Record<string, unknown>];
    expect(cuerpo.alergenos).toEqual(['lacteos', 'mani']);
    expect(cuerpo.etiquetas).toEqual(['sin_gluten']);
  });

  // @ac AC-16.1
  it.each(['Alérgenos', 'Etiquetas'] as const)('lo que no se puede usar en %s no se guarda en silencio', async (nombre) => {
    const m = await abrir();
    const antes = chips(nombre);
    await m.u.type(campo(nombre), '🥜');
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
    expect(hoja()).toHaveAccessibleName('Editar platillo');
    expect(campo(nombre)).toHaveValue('🥜');
    expect(campo(nombre)).toBeInvalid();
    expect(campo(nombre)).toHaveAccessibleDescription(/No pudimos usar «🥜»/);
    expect(within(hoja()).getByText(`No se guardó: revisa lo que escribiste en ${nombre.toLowerCase()}.`)).toBeInTheDocument();
    expect(chips(nombre)).toEqual(antes);
    expect(campo(nombre)).toHaveFocus();
    expect(within(hoja()).getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('No pudimos usar «🥜»');
    // Al corregirlo, el aviso se va y se guarda.
    await m.u.clear(campo(nombre));
    await m.u.type(campo(nombre), 'vegano');
    expect(campo(nombre)).toBeValid();
    expect(within(hoja()).queryByText(/No se guardó/)).not.toBeInTheDocument();
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toHaveLength(1);
  });

  // @ac AC-16.1
  it('de «cacahuate, 🥜» entra el cacahuate y lo otro se queda a la vista', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), 'cacahuate');
    // La coma ya agrega; el resto queda escrito.
    await m.u.type(campo('Alérgenos'), ',🥜');
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
    expect(chips('Alérgenos')).toEqual(['Cacahuate']);
    expect(campo('Alérgenos')).toHaveValue('🥜');
  });

  // @ac AC-16.1
  it('lo pegado con una parte mala entra por partes', async () => {
    const m = await abrir();
    await m.u.click(campo('Alérgenos'));
    await m.u.paste('🥜; cacahuate; huevo');
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
    expect(chips('Alérgenos')).toEqual(['Cacahuate', 'Huevo']);
    expect(campo('Alérgenos')).toHaveValue('🥜');
  });

  // @ac AC-16.1
  it('un texto de más de 40 letras no se recorta a escondidas al guardar', async () => {
    const m = await abrir();
    const largo = 'puede contener trazas de nuez y de cacahuate';
    await m.u.type(campo('Alérgenos'), largo);
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
    expect(campo('Alérgenos')).toHaveValue(largo);
    expect(campo('Alérgenos')).toHaveAccessibleDescription(/es muy largo \(máximo 40 letras\)/);
  });

  // @ac AC-16.1
  it('con 30 chips, lo escrito que no cabe lo dice y se puede borrar', async () => {
    const m = await abrir();
    await m.u.click(campo('Alérgenos'));
    await m.u.paste(Array.from({ length: 29 }, (_, i) => `a${i}`).join(', '));
    await m.u.keyboard('{Enter}');
    await m.u.type(campo('Alérgenos'), 'cacahuate');
    // Una sugerencia llena el último lugar con algo ya escrito sin agregar.
    await m.u.click(within(hoja()).getByRole('button', { name: '+ Gluten' }));
    expect(campo('Alérgenos')).toBeEnabled();
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
    expect(campo('Alérgenos')).toHaveValue('cacahuate');
    expect(campo('Alérgenos')).toHaveAccessibleDescription(/Máximo 30 por platillo: «cacahuate» no se agregó/);
    await m.u.clear(campo('Alérgenos'));
    await guardar(m);
    await cerrada();
    expect((cambios(m)[0]!.alergenos as string[])).toHaveLength(30);
  });

  // @ac AC-16.1
  it('tocar una sugerencia no borra lo que se estaba escribiendo, salvo que sea su comienzo', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), 'cacahuate');
    await m.u.click(within(hoja()).getByRole('button', { name: '+ Gluten' }));
    expect(campo('Alérgenos')).toHaveValue('cacahuate');
    await m.u.clear(campo('Alérgenos'));
    await m.u.type(campo('Alérgenos'), 'Láct');
    await m.u.click(within(hoja()).getByRole('button', { name: '+ Lácteos' }));
    expect(campo('Alérgenos')).toHaveValue('');
  });

  // @ac AC-16.1
  it('sólo espacios y comas no son nada: no estorban', async () => {
    const m = await abrir();
    await m.u.click(campo('Alérgenos'));
    await m.u.paste('  ; ; ');
    await guardar(m);
    await cerrada();
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
  });
});

describe('T-4.76 · con Enter, coma o «Agregar» lo que no cabe se queda escrito', () => {
  const largo = 'puede contener trazas de nuez y cacahuate';
  const agregarPor = {
    Enter: (m: M) => m.u.type(campo('Alérgenos'), '{Enter}'),
    coma: (m: M) => m.u.type(campo('Alérgenos'), ','),
    '«Agregar»': (m: M) => m.u.click(within(hoja()).getAllByRole('button', { name: 'Agregar' })[0]!),
  };

  // @ac AC-16.1
  it.each(Object.keys(agregarPor) as (keyof typeof agregarPor)[])('una frase larga con %s no se corta', async (via) => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), largo);
    await agregarPor[via](m);
    expect(chips('Alérgenos')).toEqual([]);
    expect(campo('Alérgenos')).toHaveValue(via === 'coma' ? `${largo},` : largo);
    expect(within(hoja()).getByRole('status')).toHaveTextContent('es muy largo (máximo 40 letras)');
    // Todavía no hubo intento de guardar.
    expect(within(hoja()).queryByText(/No se guardó/)).not.toBeInTheDocument();
    expect(campo('Alérgenos')).toBeValid();
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
  });

  // @ac AC-16.1
  it('una frase larga no desaparece aunque su recorte ya sea un chip', async () => {
    const recortado = 'puede_contener_trazas_de_nuez_y_cacahuat';
    const m = montarMenu({ platillos: [platilloDe(1, { nombre: 'Pastor', alergenos: [recortado] })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    await m.u.click(screen.getByRole('button', { name: 'Editar Pastor' }));
    await screen.findByRole('dialog');
    await m.u.type(campo('Alérgenos'), `${largo}{Enter}`);
    expect(campo('Alérgenos')).toHaveValue(largo);
  });

  // @ac AC-16.1
  it('una clave que ya está puesta no se agrega dos veces', async () => {
    const m = montarMenu({ platillos: [platilloDe(1, { nombre: 'Pastor', alergenos: ['huevo'] })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    await m.u.click(screen.getByRole('button', { name: 'Editar Pastor' }));
    await screen.findByRole('dialog');
    await m.u.type(campo('Alérgenos'), 'Huevo{Enter}');
    expect(chips('Alérgenos')).toEqual(['Huevo']);
    expect(campo('Alérgenos')).toHaveValue('');
  });

  // @ac AC-16.1
  it('lo que no se puede usar sigue ahí tras Enter, y Guardar no cierra la hoja', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), '🥜{Enter}');
    expect(campo('Alérgenos')).toHaveValue('🥜');
    await guardar(m);
    expect(hoja()).toHaveAccessibleName('Editar platillo');
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
  });

  // @ac AC-16.1
  it('con 30 chips, Enter no borra lo escrito', async () => {
    const m = await abrir();
    await m.u.click(campo('Alérgenos'));
    await m.u.paste(Array.from({ length: 29 }, (_, i) => `a${i}`).join(', '));
    await m.u.keyboard('{Enter}');
    await m.u.paste('uno, dos');
    await m.u.keyboard('{Enter}');
    expect(chips('Alérgenos')).toHaveLength(30);
    expect(campo('Alérgenos')).toHaveValue('dos');
    await guardar(m);
    expect(m.sim.llamadasDe('cambiarPlatillo')).toHaveLength(0);
  });

  // @ac AC-16.1
  it('lo que se escribe después de la coma no se pega a lo que no entró', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), '🥜, huevo{Enter}');
    expect(chips('Alérgenos')).toEqual(['Huevo']);
    expect(campo('Alérgenos')).toHaveValue('🥜');
  });

  // @ac AC-16.1
  it('la frase larga se puede separar con una coma en medio, como pide el aviso', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), `${largo}{Enter}`);
    const corte = largo.indexOf(' y cacahuate');
    await m.u.type(campo('Alérgenos'), ',', { initialSelectionStart: corte, initialSelectionEnd: corte });
    expect(campo('Alérgenos')).toHaveValue('puede contener trazas de nuez, y cacahuate');
    await m.u.type(campo('Alérgenos'), '{Enter}');
    expect(chips('Alérgenos')).toEqual(['Puede contener trazas de nuez', 'Y cacahuate']);
    expect(campo('Alérgenos')).toHaveValue('');
  });
});

describe('T-4.76 · una sugerencia quita sólo el comienzo de lo que sugiere', () => {
  const casos: [string, 'Alérgenos' | 'Etiquetas', string, string][] = [
    ['nue', 'Alérgenos', '+ Nueces y frutos secos', ''],
    ['nuez', 'Alérgenos', '+ Nueces y frutos secos', ''],
    ['sec', 'Alérgenos', '+ Nueces y frutos secos', ''],
    ['huevo, caca', 'Alérgenos', '+ Cacahuate', 'huevo'],
    ['glu', 'Etiquetas', '+ Sin gluten', ''],
    ['huevo', 'Alérgenos', '+ Nueces y frutos secos', 'huevo'],
    ['nue, mango', 'Alérgenos', '+ Nueces y frutos secos', 'nue, mango'],
  ];

  // @ac AC-16.1
  it.each(casos)('con «%s» en %s, «%s» deja «%s»', async (escrito, nombre, sugerencia, queda) => {
    const m = await abrir();
    await m.u.click(campo(nombre));
    await m.u.paste(escrito);
    await m.u.click(within(hoja()).getByRole('button', { name: sugerencia }));
    expect(campo(nombre)).toHaveValue(queda);
  });

  // @ac AC-16.1
  it('no queda basura que se publique', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), 'nue');
    await m.u.click(within(hoja()).getByRole('button', { name: '+ Nueces y frutos secos' }));
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([{ alergenos: ['frutos_secos'] }]);
  });
});

describe('T-4.76 · cambiar la foto no deshace lo que otra persona escribió', () => {
  type Sim = M['sim'];
  const loDelOtro = (_sim: Sim): Record<string, unknown> => ({
    alergenos: ['cacahuate'],
    etiquetas: ['vegano'],
    descripcion: 'La puso otra persona',
  });

  async function quitarLaFotoMientrasOtroEdita(otro: (sim: Sim) => Record<string, unknown> = loDelOtro) {
    const m = montarMenu({ platillos: [platilloDe(1, { nombre: 'Pastor', imagen_tipo: 'foto', foto_thumb_url: '/f/p.webp' })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    await m.u.click(screen.getByRole('button', { name: 'Editar Pastor' }));
    await screen.findByRole('dialog');
    Object.assign(m.sim.platillos[0]!, otro(m.sim));
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cambiar foto' }));
    await m.u.click(await within(hoja()).findByRole('button', { name: 'Quitar la foto' }));
    await m.u.click(within(hoja()).getByRole('button', { name: 'Sí, quitar la foto' }));
    await within(hoja()).findByRole('button', { name: 'Agregar foto' });
    return m;
  }

  // @ac AC-16.1
  it.each([
    ['nombre', (_sim: Sim) => ({ nombre: 'Pastor de la casa' })],
    ['descripcion', (_sim: Sim) => ({ descripcion: 'La puso otra persona' })],
    ['precio', (_sim: Sim) => ({ precio: 99 })],
    ['categoria_id', (sim: Sim) => ({ categoria_id: sim.categorias[1]!.id })],
    ['alergenos', (_sim: Sim) => ({ alergenos: ['cacahuate'] })],
    ['etiquetas', (_sim: Sim) => ({ etiquetas: ['vegano'] })],
  ])('si otra persona cambió «%s», guardar otra cosa no lo regresa', async (campoAjeno, otro) => {
    const m = await quitarLaFotoMientrasOtroEdita(otro);
    const mio = campoAjeno === 'nombre' ? 'Precio' : 'Nombre';
    const entrada = within(hoja()).getByRole('textbox', { name: mio });
    await m.u.clear(entrada);
    await m.u.type(entrada, '30');
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([mio === 'Precio' ? { precio: 30 } : { nombre: '30' }]);
  });

  // @ac AC-16.1
  it('al guardar el nombre viaja sólo el nombre', async () => {
    const m = await quitarLaFotoMientrasOtroEdita();
    await m.u.type(within(hoja()).getByRole('textbox', { name: 'Nombre' }), ' con piña');
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([{ nombre: 'Pastor con piña' }]);
  });

  // @ac AC-16.1
  it('sin haber tocado nada, cerrar no pregunta y guardar no manda nada', async () => {
    const m = await quitarLaFotoMientrasOtroEdita();
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    await cerrada();
    await m.u.click(screen.getByRole('button', { name: 'Editar Pastor' }));
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([]);
  });
});

describe('T-4.76 · cerrar la hoja con algo escrito es un cambio sin guardar', () => {
  // @ac AC-16.1
  it.each([
    ['Escape', (m: M) => m.u.keyboard('{Escape}')],
    ['el fondo', (m: M) => m.u.click(screen.getByTestId('fondo-hoja'))],
    ['el botón Cerrar', (m: M) => m.u.click(within(hoja()).getByRole('button', { name: 'Cerrar' }))],
    ['Cancelar', (m: M) => m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }))],
  ])('con %s pregunta antes de descartar, y al seguir editando ahí está', async (_salida, salir) => {
    for (const nombre of ['Alérgenos', 'Etiquetas'] as const) {
      const m = await abrir();
      await m.u.type(campo(nombre), 'cacahuate');
      await salir(m);
      expect(hoja()).toHaveAccessibleName('¿Descartar los cambios?');
      await m.u.click(within(hoja()).getByRole('button', { name: 'Seguir editando' }));
      expect(campo(nombre)).toHaveValue('cacahuate');
      await guardar(m);
      await cerrada();
      expect((cambios(m)[0]![nombre === 'Alérgenos' ? 'alergenos' : 'etiquetas'] as string[]).at(-1)).toBe('cacahuate');
      m.unmount();
    }
  });
});

describe('T-4.76 · ir a la foto y volver', () => {
  // @ac AC-16.1
  it('lo escrito y su aviso siguen ahí', async () => {
    const m = await abrir();
    await m.u.type(campo('Alérgenos'), '🥜');
    await guardar(m);
    await m.u.type(campo('Etiquetas'), 'vegano');
    await m.u.click(within(hoja()).getByRole('button', { name: /^(Agregar|Cambiar) foto$/ }));
    await m.u.click(await within(hoja()).findByRole('button', { name: 'Volver a los datos' }));
    expect(campo('Alérgenos')).toHaveValue('🥜');
    expect(campo('Alérgenos')).toHaveAccessibleDescription(/No pudimos usar «🥜»/);
    expect(campo('Etiquetas')).toHaveValue('vegano');
  });
});

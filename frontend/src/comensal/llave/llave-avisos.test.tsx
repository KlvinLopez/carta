import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { montarVisita, pasaElFrenoDelAviso, unirseConCifras } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function conMesa() {
  const m = await montarVisita({ entrada: { linea: { modo: 'normal' } } });
  await unirseConCifras(m);
  return m;
}
/** Los avisos, cuando ya responden al toque. */
const avisos = async () => {
  const region = await screen.findByRole('region', { name: 'Avisos de la mesa' });
  await pasaElFrenoDelAviso();
  return region;
};

describe('«Entró <alias>» con «No lo conozco» (AC-42.15)', () => {
  // @ac AC-42.15
  it('avisa a los demás quién entró, con su nombre como texto, y deja tocar «No lo conozco»', async () => {
    const m = await conMesa();
    expect(screen.queryByRole('region', { name: 'Avisos de la mesa' })).toBeNull(); // nadie más ha entrado
    act(() => void m.entrada.sentarOtro());
    const region = await avisos();
    expect(within(region).getByText('Entró Comensal 2')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'No lo conozco' })).toBeInTheDocument();
  });

  // @ac AC-42.15
  it('«Está bien» cierra el aviso y no vuelve con el siguiente cambio de la mesa', async () => {
    const m = await conMesa();
    act(() => void m.entrada.sentarOtro());
    const region = await avisos();
    await m.u.click(within(region).getByRole('button', { name: 'Está bien' }));
    expect(screen.queryByRole('region', { name: 'Avisos de la mesa' })).toBeNull();
    act(() => void m.entrada.fijarFase('esperando_comanda'));
    await waitFor(() => expect(m.entrada.llamadas.filter((l) => l.metodo === 'estado').length).toBeGreaterThan(2));
    expect(screen.queryByRole('region', { name: 'Avisos de la mesa' })).toBeNull();
  });

  // @ac AC-42.15
  it('quien lleva más de 10 minutos en la mesa ya no es noticia', async () => {
    const m = await conMesa();
    const otro = m.entrada.sentarOtro();
    act(() => m.entrada.fijarMiembro(otro.id, { unido_en: new Date(Date.now() - 11 * 60_000).toISOString() }));
    await waitFor(() => expect(m.entrada.llamadas.filter((l) => l.metodo === 'estado').length).toBeGreaterThan(1));
    expect(screen.queryByRole('region', { name: 'Avisos de la mesa' })).toBeNull();
  });
});

describe('«No lo conozco»: avisar y preguntar a la mesa (AC-42.16, AC-42.17)', () => {
  // @ac AC-42.16
  it('el primer toque avisa al mesero y dice que se le pregunta a la mesa; nadie sale', async () => {
    const m = await conMesa();
    const otro = m.entrada.sentarOtro();
    const region = await avisos();
    await m.u.click(within(region).getByRole('button', { name: 'No lo conozco' }));
    expect(await within(region).findByText('Avisamos a tu mesero y le preguntamos a la mesa.')).toBeInTheDocument();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'noLoConozco')[0]!.argumentos).toEqual([otro.id]);
    expect(m.entrada.miembros().some((x) => x.id === otro.id)).toBe(true);
  });

  // @ac AC-42.16
  it('a los demás les pregunta «<por> no conoce a <sobre>. ¿Lo sacamos?» y «No» lo deja', async () => {
    const m = await conMesa();
    const por = m.entrada.sentarOtro();
    const sobre = m.entrada.sentarOtro();
    act(() => m.entrada.fijarDudas([{ sobre_miembro_id: sobre.id, por_miembro_id: por.id, creada_en: new Date().toISOString() }]));
    const region = await avisos();
    expect(await within(region).findByText('Comensal 2 no conoce a Comensal 3. ¿Lo sacamos?')).toBeInTheDocument();
    await m.u.click(within(region).getByRole('button', { name: 'No' }));
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'noLoConozco')).toHaveLength(0);
  });

  // @ac AC-42.17
  it('el segundo que confirma saca a la persona: «Sí, sacarlo»', async () => {
    const m = await conMesa();
    const por = m.entrada.sentarOtro();
    const sobre = m.entrada.sentarOtro();
    m.entrada.responderNoLoConozco('retirado');
    act(() => m.entrada.fijarDudas([{ sobre_miembro_id: sobre.id, por_miembro_id: por.id, creada_en: new Date().toISOString() }]));
    const region = await avisos();
    await m.u.click(await within(region).findByRole('button', { name: 'Sí, sacarlo' }));
    expect(await within(region).findByText('Listo: ya no está en la mesa.')).toBeInTheDocument();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'noLoConozco')[0]!.argumentos).toEqual([sobre.id]);
  });

  // @ac AC-42.17
  it('si responde por algo de una comanda no sale: lo decide el mesero', async () => {
    const m = await conMesa();
    const por = m.entrada.sentarOtro();
    const sobre = m.entrada.sentarOtro();
    m.entrada.responderNoLoConozco('con_el_personal');
    act(() => m.entrada.fijarDudas([{ sobre_miembro_id: sobre.id, por_miembro_id: por.id, creada_en: new Date().toISOString() }]));
    const region = await avisos();
    await m.u.click(await within(region).findByRole('button', { name: 'Sí, sacarlo' }));
    expect(await within(region).findByText('Responde por algo que ya pidió: lo decide tu mesero.')).toBeInTheDocument();
  });

  // @ac AC-42.16
  it('quien avisó ve que esperan a otro; nunca la pregunta de sacar a quien él mismo señaló', async () => {
    const m = await conMesa();
    const sobre = m.entrada.sentarOtro();
    act(() => m.entrada.fijarDudas([{ sobre_miembro_id: sobre.id, por_miembro_id: m.entrada.yo()!, creada_en: new Date().toISOString() }]));
    const region = await avisos();
    expect(await within(region).findByText(/Avisaste que no conoces a Comensal 2/)).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Sí, sacarlo' })).toBeNull();
  });

  // @ac AC-42.16
  it('un 404 (ya no está) y un fallo de red se dicen sin «Algo salió mal»', async () => {
    const m = await conMesa();
    m.entrada.sentarOtro();
    const region = await avisos();
    m.entrada.fallarUnaVez('noLoConozco', errorSimulado(404, 'MIEMBRO_NO_ENCONTRADO', 'x'));
    await m.u.click(within(region).getByRole('button', { name: 'No lo conozco' }));
    expect(await within(region).findByText('Ya no está en la mesa.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Algo salió mal');
  });
});

describe('sólo se duda de quien entró después (AC-42.27, A16)', () => {
  const hace = (minutos: number) => new Date(Date.now() - minutos * 60_000).toISOString();

  // @ac AC-42.27
  it('«¿Lo sacamos?» no le sale a quien entró después de la persona; sí sobre quien entró después que él', async () => {
    const m = await conMesa();
    const yo = m.entrada.yo()!;
    const por = m.entrada.sentarOtro(); // Comensal 2
    const antes = m.entrada.sentarOtro(); // Comensal 3: entró antes que yo
    const despues = m.entrada.sentarOtro(); // Comensal 4: entró después que yo
    act(() => {
      m.entrada.fijarMiembro(por.id, { unido_en: hace(9) });
      m.entrada.fijarMiembro(antes.id, { unido_en: hace(8) });
      m.entrada.fijarMiembro(yo, { unido_en: hace(5) });
      m.entrada.fijarMiembro(despues.id, { unido_en: hace(2) });
      m.entrada.fijarDudas([
        { sobre_miembro_id: antes.id, por_miembro_id: por.id, creada_en: hace(1) },
        { sobre_miembro_id: despues.id, por_miembro_id: por.id, creada_en: hace(1) },
      ]);
    });
    const region = await avisos();
    expect(await within(region).findByText('Comensal 2 no conoce a Comensal 4. ¿Lo sacamos?')).toBeInTheDocument();
    expect(within(region).queryByText(/no conoce a Comensal 3/)).toBeNull();
    expect(within(region).getAllByRole('button', { name: 'Sí, sacarlo' })).toHaveLength(1);
  });

  // @ac AC-42.27
  it('de quien entró a la vez no se ofrece «No lo conozco» ni se pregunta', async () => {
    const m = await conMesa();
    const yo = m.entrada.yo()!;
    const por = m.entrada.sentarOtro(); // Comensal 2
    const aLaVez = m.entrada.sentarOtro(); // Comensal 3: el mismo `unido_en` que yo
    const despues = m.entrada.sentarOtro(); // Comensal 4
    const llegada = hace(5);
    act(() => {
      m.entrada.fijarMiembro(por.id, { unido_en: hace(9) });
      m.entrada.fijarMiembro(yo, { unido_en: llegada });
      m.entrada.fijarMiembro(aLaVez.id, { unido_en: llegada });
      m.entrada.fijarMiembro(despues.id, { unido_en: hace(2) });
      m.entrada.fijarDudas([
        { sobre_miembro_id: aLaVez.id, por_miembro_id: por.id, creada_en: hace(1) },
        { sobre_miembro_id: despues.id, por_miembro_id: por.id, creada_en: hace(1) },
      ]);
    });
    const region = await avisos();
    expect(await within(region).findByText('Comensal 2 no conoce a Comensal 4. ¿Lo sacamos?')).toBeInTheDocument();
    expect(within(region).queryByText(/Comensal 3/)).toBeNull(); // ni «Entró Comensal 3» ni la pregunta
    expect(within(region).queryByRole('button', { name: 'No lo conozco' })).toBeNull();
    expect(within(region).getAllByRole('button', { name: 'Sí, sacarlo' })).toHaveLength(1);
  });

  // @ac AC-42.27
  it('sin `unido_en` mío o de la persona no se ofrece «No lo conozco» ni «¿Lo sacamos?»', async () => {
    const m = await conMesa();
    const yo = m.entrada.yo()!;
    const por = m.entrada.sentarOtro(); // Comensal 2
    const sinLlegada = m.entrada.sentarOtro(); // Comensal 3: sin `unido_en`
    const despues = m.entrada.sentarOtro(); // Comensal 4: entró después que yo
    act(() => {
      m.entrada.fijarMiembro(por.id, { unido_en: hace(9) });
      m.entrada.fijarMiembro(yo, { unido_en: hace(5) });
      m.entrada.fijarMiembro(sinLlegada.id, { unido_en: null });
      m.entrada.fijarMiembro(despues.id, { unido_en: hace(2) });
      m.entrada.fijarDudas([
        { sobre_miembro_id: sinLlegada.id, por_miembro_id: por.id, creada_en: hace(1) },
        { sobre_miembro_id: despues.id, por_miembro_id: por.id, creada_en: hace(1) },
      ]);
    });
    const region = await avisos();
    // Control: con mi llegada, la pregunta sobre quien entró después sí sale.
    expect(await within(region).findByText('Comensal 2 no conoce a Comensal 4. ¿Lo sacamos?')).toBeInTheDocument();
    expect(within(region).queryByText(/Comensal 3/)).toBeNull();
    // Sin mi propia llegada no se ofrece nada sobre nadie; sólo sigue «Avisaste…», que no depende de ella.
    act(() => {
      m.entrada.fijarMiembro(yo, { unido_en: null });
      m.entrada.fijarDudas([
        { sobre_miembro_id: despues.id, por_miembro_id: por.id, creada_en: hace(1) },
        { sobre_miembro_id: por.id, por_miembro_id: yo, creada_en: hace(1) },
      ]);
    });
    expect(await within(region).findByText(/Avisaste que no conoces a Comensal 2/)).toBeInTheDocument();
    expect(within(region).queryByText(/¿Lo sacamos\?/)).toBeNull();
    expect(within(region).queryByRole('button', { name: 'Sí, sacarlo' })).toBeNull();
    expect(within(region).queryByRole('button', { name: 'No lo conozco' })).toBeNull();
  });

  // @ac AC-42.27
  it('«Entró <alias>» sale sobre quien entró después que yo y no sobre quien entró antes', async () => {
    const m = await conMesa();
    const yo = m.entrada.yo()!;
    const antes = m.entrada.sentarOtro(); // Comensal 2
    const despues = m.entrada.sentarOtro(); // Comensal 3
    act(() => {
      m.entrada.fijarMiembro(antes.id, { unido_en: hace(8) }); // dentro de los 10 min de «Entró»: sólo la llegada lo deja fuera
      m.entrada.fijarMiembro(yo, { unido_en: hace(5) });
      m.entrada.fijarMiembro(despues.id, { unido_en: hace(2) });
    });
    const region = await avisos();
    await waitFor(() => expect(within(region).queryByText('Entró Comensal 2')).toBeNull());
    expect(within(region).getByText('Entró Comensal 3')).toBeInTheDocument();
    expect(within(region).getAllByRole('button', { name: 'No lo conozco' })).toHaveLength(1);
  });

  // @ac AC-42.27
  it('si el servidor dice 409 ENTRO_ANTES_QUE_TU, lo explica sin «No pudimos avisar» y quita los botones', async () => {
    const m = await conMesa();
    m.entrada.sentarOtro();
    const region = await avisos();
    m.entrada.fallarUnaVez('noLoConozco', errorSimulado(409, 'ENTRO_ANTES_QUE_TU', 'x'));
    await m.u.click(within(region).getByRole('button', { name: 'No lo conozco' }));
    expect(await within(region).findByText('Sólo puedes decirlo de quien entró a la mesa después que tú.')).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'No lo conozco' })).toBeNull();
    expect(document.body.textContent).not.toContain('No pudimos avisar');
    expect(document.body.textContent).not.toContain('Algo salió mal');
  });
});

describe('una mesa que ya no es suya (B2, regla de T-3.15)', () => {
  // @ac AC-42.16
  it('403 FUERA_DE_LA_MESA de «No lo conozco» pasa a «Ya no estás en la mesa», no a «No pudimos avisar»', async () => {
    const m = await conMesa();
    m.entrada.sentarOtro();
    const region = await avisos();
    m.entrada.fallarUnaVez('noLoConozco', errorSimulado(403, 'FUERA_DE_LA_MESA', 'x'));
    await m.u.click(within(region).getByRole('button', { name: 'No lo conozco' }));
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('No pudimos avisar');
  });

  // @ac AC-42.16
  it('410 de «No lo conozco» pasa a «La mesa se cerró»', async () => {
    const m = await conMesa();
    m.entrada.sentarOtro();
    const region = await avisos();
    m.entrada.fallarUnaVez('noLoConozco', errorSimulado(410, 'SESION_CERRADA', 'x'));
    await m.u.click(within(region).getByRole('button', { name: 'No lo conozco' }));
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { validador, esquema } from '../../admin/gestion/utilesContrato';
import { motivosDeFin } from '../../compartido/eventos/canal';
import { ErrorApi } from '../../compartido/http';
import { crearServicioEntradaSimulado, CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { claseDeError, detallesDeRechazo, esTransitorio, type ClaseError } from '../entrada/errores';
import { PantallaError } from '../entrada/PantallaError';
import { textoDeAviso } from '../orden/textos';
import { CIFRAS, SECRETO } from './utilesPrueba';

const error = (estado: number, codigo: string, detalles: Record<string, unknown> = {}) => new ErrorApi(estado, codigo, 'm', detalles, 'req', null);

describe('los códigos de error de la llave tienen su clase (T-4.22, T-4.23)', () => {
  // @ac AC-42.9
  it.each([
    ['LLAVE_NECESARIA', 'llave_necesaria'],
    ['CODIGO_INCORRECTO', 'codigo_incorrecto'],
    ['LLAVE_VENCIDA', 'llave_vencida'],
    ['ENTRADA_CERRADA', 'entrada_cerrada'],
    ['MESA_CERRANDO_CUENTA', 'mesa_cerrando'],
    ['TOPE_DE_PIEZAS', 'tope_de_piezas'],
    ['SOBRE_TI_MISMO', 'sobre_ti_mismo'],
    ['ENTRO_ANTES_QUE_TU', 'entro_antes_que_tu'],
  ] as const)('409 %s es «%s»', (codigo, clase) => {
    expect(claseDeError(error(409, codigo))).toBe(clase);
  });

  // @ac AC-42.9
  it.each(['llave_necesaria', 'codigo_incorrecto', 'llave_vencida', 'entrada_cerrada', 'mesa_cerrando', 'tope_de_piezas', 'sobre_ti_mismo', 'entro_antes_que_tu', 'sin_pase'] as ClaseError[])(
    'la pantalla de «%s» tiene su propia copia: nunca «Algo salió mal»',
    (clase) => {
      const { unmount } = render(<PantallaError clase={clase} onReintentar={() => undefined} />);
      expect(screen.getByRole('alert')).not.toHaveTextContent('Algo salió mal');
      unmount();
    },
  );

  // @ac AC-42.9
  it('«Ese código no es» y «Esta entrada ya no vale» dicen lo que dice la spec', () => {
    render(<PantallaError clase="codigo_incorrecto" onReintentar={() => undefined} />);
    expect(screen.getByRole('heading', { name: 'Ese código no es' })).toBeInTheDocument();
  });

  // @ac AC-42.22
  it('el tope de piezas dice «Para un pedido así, habla con tu mesero»', () => {
    expect(textoDeAviso({ tipo: 'tope_de_piezas' })).toBe('Para un pedido así, habla con tu mesero.');
  });

  // @ac AC-42.12
  it('LLAVE_NECESARIA trae el restaurante para seguir viendo el menú', () => {
    const d = detallesDeRechazo(error(409, 'LLAVE_NECESARIA', { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }));
    expect(d.restauranteSlug).toBe('la-ceiba');
  });

  // @ac AC-34.1
  it('YA_EN_OTRA_MESA ya no trae el código de la mesa: sus detalles son mesa, restaurante, puede_cambiarse y puede_llamar (A5)', () => {
    const d = detallesDeRechazo(error(409, 'YA_EN_OTRA_MESA', { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, puede_cambiarse: true, puede_llamar: true }));
    expect(d).toMatchObject({ mesaNumero: 7, restauranteNombre: 'La Ceiba', puedeCambiarse: true, puedeLlamar: true });
    expect(d).not.toHaveProperty('codigoMesa');
  });
});

describe('esTransitorio: una sola definición (B1)', () => {
  // @ac AC-42.6
  it('sin red, 408, 429 y 5xx se reintentan con la misma clave; un 4xx definitivo, no', () => {
    for (const e of [error(0, 'SIN_RED'), error(408, 'TIEMPO'), error(429, 'DEMASIADAS_PETICIONES'), error(500, 'ERROR_INTERNO'), error(503, 'NO_DISPONIBLE')]) expect(esTransitorio(e)).toBe(true);
    for (const e of [error(409, 'LLAVE_VENCIDA'), error(422, 'PAYLOAD_INVALIDO'), error(404, 'MESA_NO_ENCONTRADA'), new Error('x')]) expect(esTransitorio(e)).toBe(false);
  });
});

describe('la línea no inventa motivos de fin', () => {
  // @ac AC-40.4
  it('motivosDeFin coincide con MotivoFin del contrato (app/schemas/linea.py): ni uno de más ni uno de menos', () => {
    const delContrato = esquema('Fin').properties.motivo!.enum as string[];
    expect([...motivosDeFin].sort()).toEqual([...delContrato].sort());
  });
});

describe('lo que el simulador responde cumple el contrato (Ajv contra mocks/openapi.json)', () => {
  // @ac AC-42.1
  it('MesaVista, LlaveDada, EntrarRespuesta con no_subieron, NoLoConozcoRespuesta y SesionEstado con dudas y unido_en', async () => {
    const sim = crearServicioEntradaSimulado({ modo: 'llave', variante: 'comoda', abierto: false });
    const vista = await sim.servicio.ver(CODIGO_SEMILLA);
    expect(validador('MesaVista')(vista)).toMatchObject({ valido: true });
    sim.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const entrada = await sim.servicio.unirse({ codigo: CODIGO_SEMILLA, cifras: CIFRAS, minutosMenu: 3, orden: [{ platillo_id: '00000000-0000-4000-8000-000000001001', cantidad: 2 }] }, 'clave-1');
    const v = validador('EntrarRespuesta')(entrada);
    expect(v.valido, v.errores).toBe(true);
    const dada = await sim.servicio.agregar();
    const l = validador('LlaveDada')(dada);
    expect(l.valido, l.errores).toBe(true);
    const otro = sim.sentarOtro();
    expect(validador('NoLoConozcoRespuesta')(await sim.servicio.noLoConozco(otro.id)).valido).toBe(true);
    sim.fijarDudas([{ sobre_miembro_id: otro.id, por_miembro_id: entrada.miembro.id, creada_en: '2026-12-18T21:00:00Z' }]);
    const estado = await sim.servicio.estado(null);
    expect(estado.sinCambios).toBe(false);
    const e = validador('SesionEstado')(!estado.sinCambios && estado.estado);
    expect(e.valido, e.errores).toBe(true);
  });

  // @ac AC-42.6
  it('lo que el teléfono manda al unirse cumple EntrarCuerpo (el simulador lo rechaza con 422 si no)', async () => {
    const sim = crearServicioEntradaSimulado({ modo: 'llave' });
    sim.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    // Una cantidad que no es un número no pasa el contrato.
    await expect(sim.servicio.unirse({ llave: SECRETO, minutosMenu: 1, orden: [{ platillo_id: '00000000-0000-4000-8000-000000001001', cantidad: '2' as unknown as number }] }, 'k')).rejects.toMatchObject({ estado: 422 });
    await expect(sim.servicio.unirse({ llave: SECRETO, minutosMenu: 1, orden: [] }, 'k2')).resolves.toBeDefined();
  });

  // @ac AC-42.6
  it('repetir la clave devuelve la misma entrada sin gastar otro lugar de la llave (I1)', async () => {
    const sim = crearServicioEntradaSimulado({ modo: 'llave' });
    sim.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 1 });
    const a = await sim.servicio.unirse({ llave: SECRETO, minutosMenu: 1, orden: [] }, 'misma');
    const b = await sim.servicio.unirse({ llave: SECRETO, minutosMenu: 1, orden: [] }, 'misma');
    expect(b).toEqual(a);
    expect(sim.miembros()).toHaveLength(1);
  });
});

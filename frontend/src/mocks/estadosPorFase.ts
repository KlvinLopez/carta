import type { FaseMesa } from '../comensal/canal/fase';
import type { SesionEstado } from '../comensal/entrada/servicio';

/**
 * Un `GET /p/sesion` por fase de la mesa (T-3.21), con la forma de `SesionEstado`. Hoy el servidor sólo llena
 * `armando` y `listo`; las demás fases las llenan T-3.2 y T-3.8: estos ejemplos se validan con Ajv contra
 * `mocks/openapi.json` para que el intervalo del modo degradado esté probado antes de que existan.
 */
const YO = '00000000-0000-4000-8000-000000000001';
const OTRO = '00000000-0000-4000-8000-000000000002';
const SESION = '00000000-0000-4000-8000-900000000001';
const HORA = '2026-11-30T20:15:00Z';

type EstadoMiembro = SesionEstado['miembros'][number]['estado'];
type EstadoComanda = NonNullable<SesionEstado['comandas']>[number]['estado'];

function estado(
  yo: EstadoMiembro,
  comandas: EstadoComanda[] = [],
  extra: Partial<SesionEstado> = {},
  itemsDelOtro: SesionEstado['miembros'][number]['items'] = null,
): SesionEstado {
  return {
    id: SESION,
    estado: 'activa',
    mesa: { numero: 7, capacidad: 4 },
    yo: YO,
    listos: yo === 'listo' ? 1 : 0,
    total_miembros: 2,
    miembros: [
      { id: YO, alias: 'Comensal 1', color_avatar: '#4F1728', rol: 'host', estado: yo },
      { id: OTRO, alias: 'Comensal 2', color_avatar: '#B8860B', rol: 'miembro', estado: 'armando', items: itemsDelOtro },
    ],
    comandas: comandas.map((e, i) => ({
      id: `00000000-0000-4000-8000-0000000c000${i + 1}`,
      secuencia: i + 1,
      estado: e,
      creada_en: HORA,
    })),
    entrada_cerrada: false,
    ultima_accion_en: HORA,
    ...extra,
  };
}

const miOrdenArmando: SesionEstado['mi_orden'] = {
  id: '00000000-0000-4000-8000-0000000d0001',
  estado: 'armando',
  items: [
    {
      id: '00000000-0000-4000-8000-0000000e0001',
      platillo_id: '00000000-0000-4000-8000-0000000f0001',
      nombre: 'Enchiladas suizas',
      cantidad: 1,
      notas: null,
      precio_unitario: 145,
      subtotal: 145,
    },
  ],
  subtotal: 145,
};

export const ESTADOS_POR_FASE: { nombre: string; fase: FaseMesa; estado: SesionEstado }[] = [
  { nombre: 'armando', fase: 'armando', estado: estado('armando') },
  { nombre: 'listo, esperando a los demás', fase: 'armando', estado: estado('listo') },
  { nombre: 'flotante', fase: 'armando', estado: estado('flotante') },
  { nombre: 'comanda abierta', fase: 'esperando_comanda', estado: estado('listo', ['abierta'], { estado: 'lista_para_enviar' }) },
  { nombre: 'comanda atendida', fase: 'esperando_comanda', estado: estado('armando', ['servida', 'atendida']) },
  { nombre: 'servida', fase: 'servida', estado: estado('armando', ['servida']) },
  { nombre: 'servida y armando otra ronda', fase: 'armando', estado: estado('armando', ['servida'], { mi_orden: miOrdenArmando }) },
  { nombre: 'comanda atendida y armando otra ronda', fase: 'armando', estado: estado('armando', ['atendida'], { mi_orden: miOrdenArmando }) },
  {
    nombre: 'comanda abierta y otro miembro armando otra ronda',
    fase: 'armando',
    estado: estado('listo', ['abierta'], {}, [{ platillo_id: '00000000-0000-4000-8000-0000000f0002', cantidad: 1, nombre: 'Flan napolitano', notas: null }]),
  },
  { nombre: 'su cuenta cerrada', fase: 'cuenta_cerrada', estado: estado('cuenta_cerrada', ['servida'], { estado: 'cuenta_cerrada' }) },
  { nombre: 'su cuenta pagada', fase: 'pagada', estado: estado('pagada', ['servida'], { estado: 'pagada' }) },
];

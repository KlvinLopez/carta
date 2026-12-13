import { ErrorApi } from '../compartido/http';
import type {
  ComandaOp,
  ComandasOp,
  LlamadaOp,
  Leida,
  MesaDetalleOp,
  MesaOp,
  MesasOp,
  Permiso,
  PersonalDelRestaurante,
  PlatilloOp,
  ResumenTurno,
  ServicioOp,
  SesionPersonal,
} from '../personal/servicio';
import { crearServidorDeLineas, type OpcionesLineas } from './lineaSimulada';

/** PIN de las personas simuladas (sólo de pruebas y capturas; el real sólo existe como hash Argon2id). */
export const PIN_SIMULADO = '1234';
export const SLUG_SIMULADO = 'la-ceiba';

const uuid = (tipo: string, n: number) => `00000000-0000-4000-8000-${tipo}${String(n).padStart(10, '0')}`;
export const idMesa = (n: number) => uuid('0a', n);
export const idComanda = (n: number) => uuid('0b', n);
export const idLlamada = (n: number) => uuid('0c', n);
export const idPersona = (n: number) => uuid('0d', n);
export const idPlatillo = (n: number) => uuid('0e', n);

const PERMISOS_MESERO: Permiso[] = ['marcar_agotado', 'cerrar_cuenta_comensal'];
const PERMISOS_CAPITAN: Permiso[] = [...PERMISOS_MESERO, 'cerrar_cuentas_mesa', 'cambiar_entrada', 'regenerar_codigo'];

export type MetodoOp = Exclude<keyof ServicioOp, 'abrirLinea'>;

export interface OpcionesOpSimulado {
  rol?: 'mesero' | 'capitan';
  /** Sin cookie: toda lectura da 401 hasta entrar con el PIN. */
  autenticado?: boolean;
  linea?: OpcionesLineas;
  /** Permisos de la persona (por omisión, los del rol). */
  permisos?: Permiso[];
  /** Lo que ya está en el piso al entrar: una comanda abierta por mesa y una llamada pendiente por mesa. */
  sembrar?: { comandas?: number[]; llamadas?: number[] };
  ahora?: () => number;
}

export function crearServicioOpSimulado(opciones: OpcionesOpSimulado = {}) {
  const ahora = opciones.ahora ?? (() => Date.now());
  const iso = (haceMin: number) => new Date(ahora() - haceMin * 60_000).toISOString();
  let rol = opciones.rol ?? 'mesero';
  let autenticado = opciones.autenticado ?? true;
  let nComanda = 10;
  let nLlamada = 10;
  const llamadasHechas: { metodo: MetodoOp; argumentos: unknown[] }[] = [];
  const fallos: Partial<Record<MetodoOp, ErrorApi[]>> = {};

  const personas: PersonalDelRestaurante['personas'] = [
    { id: idPersona(1), nombre: 'Valeria Ruiz' },
    { id: idPersona(2), nombre: 'Luis Ortega' },
  ];
  const roles: Record<string, 'mesero' | 'capitan'> = { [idPersona(1)]: 'capitan', [idPersona(2)]: 'mesero' };
  let persona = personas[1]!;

  const mesas: MesaOp[] = [1, 2, 3, 4].map((n) => ({
    id: idMesa(n),
    numero: n,
    capacidad: 4,
    estado: n === 1 ? 'libre' : 'abierta',
    sesion_id: n === 1 ? null : uuid('0f', n),
    abierta_en: n === 1 ? null : iso(30),
    ultima_accion_en: n === 1 ? null : iso(5),
    comensales: n === 1 ? 0 : 2,
    listos: n === 2 ? 1 : 0,
    entrada_cerrada: false,
    solicitudes_pendientes: 0,
    avisos_pagado: 0,
    llamadas_pendientes: 0,
    ultima_comanda: null,
    platillos_sin_confirmar: false,
    aviso_por_limpiar: null,
  }));
  const comandas: ComandaOp[] = [];
  const llamadas: LlamadaOp[] = [];
  const platillos: PlatilloOp[] = [
    { id: idPlatillo(1), nombre: 'Cochinita pibil', categoria: 'Platos fuertes', disponible: true, no_disponible_desde: null, no_disponible_por: null },
    { id: idPlatillo(2), nombre: 'Pozole rojo', categoria: 'Platos fuertes', disponible: true, no_disponible_desde: null, no_disponible_por: null },
    { id: idPlatillo(3), nombre: 'Flan de cajeta', categoria: 'Postres', disponible: true, no_disponible_desde: null, no_disponible_por: null },
  ];

  const servidor = crearServidorDeLineas(() => etagMesas(), opciones.linea);
  // Como el servidor real (T-3.4): la versión cambia con el (id, estado) de cada comanda pendiente y con los ids de
  // las llamadas pendientes; un agotado, por ejemplo, no la mueve.
  const firma = () =>
    [
      ...comandas.filter((c) => c.estado === 'abierta' || c.estado === 'atendida').map((c) => `${c.id}:${c.estado}`),
      ...llamadas.filter((l) => !l.atendida_en).map((l) => l.id),
    ].join('|');
  const etagMesas = () => `"m:${firma()}"`;
  const etagComandas = () => `"c:${firma()}"`;
  const avisar = () => servidor.avisar();

  function sesion(): SesionPersonal {
    return {
      persona: { id: persona.id, nombre: persona.nombre, rol },
      restaurante: { id: uuid('10', 1), nombre: 'La Ceiba', slug: SLUG_SIMULADO },
      permisos: opciones.permisos ?? (rol === 'capitan' ? PERMISOS_CAPITAN : PERMISOS_MESERO),
    };
  }
  function refrescarMesa(m: MesaOp) {
    const propias = comandas.filter((c) => c.mesa_id === m.id).sort((a, b) => b.secuencia - a.secuencia);
    const u = propias[0];
    m.ultima_comanda = u ? { id: u.id, secuencia: u.secuencia, estado: u.estado, creada_en: u.creada_en } : null;
    m.llamadas_pendientes = llamadas.filter((l) => l.mesa_id === m.id && !l.atendida_en).length;
  }
  const detalleDe = (m: MesaOp): MesaDetalleOp => {
    refrescarMesa(m);
    const propias = comandas.filter((c) => c.mesa_id === m.id);
    return {
      mesa: structuredClone(m),
      miembros: [],
      comandas: structuredClone(propias),
      llamadas: structuredClone(llamadas.filter((l) => l.mesa_id === m.id)),
      solicitudes: [],
      historial: [],
    };
  };

  async function entrar(metodo: MetodoOp, ...argumentos: unknown[]) {
    llamadasHechas.push({ metodo, argumentos });
    const fallo = fallos[metodo]?.shift();
    if (fallo) throw fallo;
    if (metodo !== 'personal' && metodo !== 'entrar' && !autenticado) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Entra con tu PIN.');
  }
  const encontrar = <T extends { id: string }>(lista: T[], id: string, codigo: string): T => {
    const x = lista.find((e) => e.id === id);
    if (!x) throw new ErrorApi(404, codigo, 'No encontrado.');
    return x;
  };

  const servicio: ServicioOp = {
    async personal(slug) {
      await entrar('personal', slug);
      if (slug !== SLUG_SIMULADO) throw new ErrorApi(404, 'RESTAURANTE_NO_ENCONTRADO', 'No encontrado.');
      return { restaurante_nombre: 'La Ceiba', personas: structuredClone(personas) };
    },
    async entrar(slug, personalId, pin) {
      await entrar('entrar', slug, personalId, '***');
      const p = personas.find((x) => x.id === personalId);
      if (slug !== SLUG_SIMULADO || !p) throw new ErrorApi(404, 'PERSONA_NO_ENCONTRADA', 'No encontrada.');
      if (pin !== PIN_SIMULADO) throw new ErrorApi(401, 'PIN_INCORRECTO', 'PIN incorrecto.');
      persona = p;
      rol = roles[p.id]!;
      autenticado = true;
      return sesion();
    },
    async salir() {
      await entrar('salir');
      autenticado = false;
    },
    async mesas(etag): Promise<Leida<MesasOp>> {
      await entrar('mesas', etag);
      if (etag === etagMesas()) return { sinCambios: true };
      mesas.forEach(refrescarMesa);
      return {
        sinCambios: false,
        etag: etagMesas(),
        datos: { yo: sesion(), ajustes: { amarillo_min: 20, rojo_min: 40, recordatorio_min: 30 }, mesas: structuredClone(mesas) },
      };
    },
    async comandas(etag): Promise<Leida<ComandasOp>> {
      await entrar('comandas', etag);
      if (etag === etagComandas()) return { sinCambios: true };
      return {
        sinCambios: false,
        etag: etagComandas(),
        datos: {
          comandas: structuredClone(comandas.filter((c) => c.estado !== 'servida' && c.estado !== 'cancelada')),
          llamadas: structuredClone(llamadas.filter((l) => !l.atendida_en)),
        },
      };
    },
    async mesa(mesaId) {
      await entrar('mesa', mesaId);
      return detalleDe(encontrar(mesas, mesaId, 'MESA_NO_ENCONTRADA'));
    },
    async atenderComanda(comandaId) {
      await entrar('atenderComanda', comandaId);
      const c = encontrar(comandas, comandaId, 'COMANDA_NO_ENCONTRADA');
      if (c.estado !== 'abierta') throw new ErrorApi(409, 'COMANDA_YA_ATENDIDA', 'Ya estaba atendida.');
      c.estado = 'atendida';
      c.atendida_en = iso(0);
      c.atendida_por = persona.nombre;
      avisar();
      return structuredClone(c);
    },
    async servirComanda(comandaId) {
      await entrar('servirComanda', comandaId);
      const c = encontrar(comandas, comandaId, 'COMANDA_NO_ENCONTRADA');
      if (c.estado !== 'atendida') throw new ErrorApi(409, 'COMANDA_NO_ATENDIDA', 'Primero hay que atenderla.');
      c.estado = 'servida';
      c.servida_en = iso(0);
      avisar();
      return structuredClone(c);
    },
    async atenderLlamada(llamadaId) {
      await entrar('atenderLlamada', llamadaId);
      const l = encontrar(llamadas, llamadaId, 'LLAMADA_NO_ENCONTRADA');
      l.atendida_en = iso(0);
      avisar();
      return structuredClone(l);
    },
    async platillos(q) {
      await entrar('platillos', q);
      const clave = q.trim().toLocaleLowerCase('es');
      return structuredClone(platillos.filter((p) => p.nombre.toLocaleLowerCase('es').includes(clave)));
    },
    async marcarDisponible(platilloId, disponible) {
      await entrar('marcarDisponible', platilloId, disponible);
      const p = encontrar(platillos, platilloId, 'PLATILLO_NO_ENCONTRADO');
      p.disponible = disponible;
      p.no_disponible_desde = disponible ? null : iso(0);
      p.no_disponible_por = disponible ? null : persona.nombre;
      return structuredClone(p);
    },
    async resumen(): Promise<ResumenTurno> {
      await entrar('resumen');
      if (rol !== 'capitan') throw new ErrorApi(404, 'NO_ENCONTRADO', 'No encontrado.');
      return {
        desde: iso(240),
        comandas: comandas.length,
        comandas_servidas: comandas.filter((c) => c.estado === 'servida').length,
        mesas_atendidas: new Set(comandas.filter((c) => c.estado !== 'abierta').map((c) => c.mesa_id)).size,
        llamadas: llamadas.length,
        atencion_media_s: 95,
      };
    },
    abrirLinea: () => servidor.abrir('/api/v1/op/eventos'),
  };

  const api = {
    servicio,
    linea: servidor,
    llamadas: llamadasHechas,
    cuantas: (metodo: MetodoOp) => llamadasHechas.filter((l) => l.metodo === metodo).length,
    mesas,
    comandas,
    platillos,
    etagMesas,
    /** Un comensal confirma su orden: nace una comanda abierta y el servidor avisa por la línea. */
    crearComanda(numero: number, items: { nombre: string; cantidad: number; notas?: string }[] = [{ nombre: 'Cochinita pibil', cantidad: 2 }], haceMin = 0, avisa = true): ComandaOp {
      const mesa = mesas.find((m) => m.numero === numero)!;
      const secuencia = comandas.filter((c) => c.mesa_id === mesa.id).length + 1;
      const n = ++nComanda;
      const c: ComandaOp = {
        id: idComanda(n),
        mesa_id: mesa.id,
        mesa_numero: mesa.numero,
        sesion_id: mesa.sesion_id ?? uuid('0f', numero),
        secuencia,
        estado: 'abierta',
        creada_en: iso(haceMin),
        atendida_en: null,
        servida_en: null,
        atendida_por: null,
        total_estimado: items.reduce((t, i) => t + i.cantidad * 145, 0),
        num_comensales: 1,
        por_comensal: [
          {
            miembro_id: uuid('11', n),
            alias: 'Ana',
            items: items.map((i, k) => ({ item_id: uuid('12', n * 10 + k), nombre: i.nombre, cantidad: i.cantidad, notas: i.notas ?? null, estado: 'vigente' as const })),
          },
        ],
      };
      mesa.estado = 'abierta';
      mesa.sesion_id ??= c.sesion_id;
      comandas.push(c);
      if (avisa) avisar();
      return structuredClone(c);
    },
    crearLlamada(numero: number, avisa = true): LlamadaOp {
      const mesa = mesas.find((m) => m.numero === numero)!;
      const l: LlamadaOp = { id: idLlamada(++nLlamada), mesa_id: mesa.id, mesa_numero: numero, motivo: 'atencion', creada_en: iso(0), atendida_en: null };
      llamadas.push(l);
      if (avisa) avisar();
      return structuredClone(l);
    },
    /** El servidor ya no reconoce la cookie (venció o la persona cambió de PIN). */
    vencerSesion() {
      autenticado = false;
    },
    fallarSiguiente(metodo: MetodoOp, error: ErrorApi) {
      (fallos[metodo] ??= []).push(error);
    },
  };
  // Lo que ya estaba al entrar: sin aviso, porque nadie lo estaba escuchando todavía.
  for (const n of opciones.sembrar?.comandas ?? []) api.crearComanda(n, undefined, 3, false);
  for (const n of opciones.sembrar?.llamadas ?? []) api.crearLlamada(n, false);
  return api;
}

export type OpSimulado = ReturnType<typeof crearServicioOpSimulado>;

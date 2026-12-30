import { useCallback, useEffect, useRef, useState } from 'react';

import { iniciarSondeo, SONDEO_RETRY_AFTER_MAX_MS } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import { claseDeError, esTransitorio } from '../entrada/errores';
import type { ComoSale, SesionEstado } from '../entrada/servicio';
import type { CuentaComensal, PendientesAlCerrar, ServicioCuenta } from './servicioCuenta';
import { useLecturaDeLasRondas, useLecturaPorComandaNueva } from './useLecturaDeLasRondas';

export type AvisoCuenta = 'sin_conexion' | 'limite' | 'credencial' | 'generico';

export type ResultadoCuenta =
  | { ok: true; cuenta: CuentaComensal }
  /** Quedan platillos sin confirmar: se pregunta qué hacer con ellos (409 `PENDIENTES_SIN_CONFIRMAR`). */
  | { ok: false; motivo: 'pendientes' }
  /** Al confirmar lo pendiente, algo se había agotado (409 `PLATILLO_NO_DISPONIBLE`): cuáles renglones de la orden. */
  | { ok: false; motivo: 'fuera_del_menu'; itemIds: string[] }
  /** El total pasa del máximo (422 `TOTAL_FUERA_DE_RANGO`). */
  | { ok: false; motivo: 'rango' }
  /** El personal ya validó el pago: la propina quedó como estaba (409 `PAGO_YA_VALIDADO`, AC-37.8). */
  | { ok: false; motivo: 'pago_validado' }
  /** La cuenta que quedó ya suma otra cosa: nada se movió (409 `TOTAL_CAMBIADO`, AC-31.14). */
  | { ok: false; motivo: 'total_cambiado'; totalCentavos: number }
  /** Otra persona se la quedó primero (409 `CUENTA_YA_TOMADA`, AC-31.15). */
  | { ok: false; motivo: 'ya_tomada'; laPaga: { miembroId: string; alias: string } }
  /** Ya no está en la mesa: el personal la pasó o le cancelaron todo (404 `MIEMBRO_NO_ENCONTRADO`). */
  | { ok: false; motivo: 'no_esta' }
  /** Quedó una cuenta en la mesa y nadie cierra la suya hasta que alguien la pague (409 `CUENTA_EN_LA_MESA`, AC-31.13). */
  | { ok: false; motivo: 'cuenta_en_la_mesa' }
  /**
   * De «Yo pago la de Ana»: no hay respuesta, o no se puede leer, así que pudo hacerse o no; y el 429, que no contesta por
   * un intento anterior. No se afirma nada (`repetirCambio.ts` los repite).
   */
  | { ok: false; motivo: 'sin_respuesta' | 'limite'; reintentarEn: number | null }
  /** De «Yo pago la de Ana»: un 4xx que no es de Carta (el borde, el wifi del hotel). No contesta por un intento anterior. */
  | { ok: false; motivo: 'generico'; sinEnvoltura: true }
  | { ok: false; motivo: 'cuenta_abierta' | 'ocupado' | AvisoCuenta };

export interface PropsUseCuenta {
  /** El estado que entrega el canal (`useEntrada`): nunca se sondea aparte. */
  estado: SesionEstado | null;
  servicio: ServicioCuenta;
  /** La hoja de la cuenta está abierta: se lee la cuenta aunque todavía no esté cerrada. */
  activa: boolean;
  /** «Mi orden» está a la vista: con una ronda enviada sus partidas dicen qué pidió en cada una (AC-12.7). */
  ordenALaVista?: boolean;
  /** 410: la mesa se cerró. */
  alCerrarse?: () => void;
  /** 403 `FUERA_DE_LA_MESA`: el personal ya no lo tiene en la mesa. */
  alSalirDeLaMesa?: () => void;
}

/** Cada cuánto se repite una lectura que falló con la cuenta cerrada; retrocede al doble hasta 30 s, ±20 % (supuestos). */
export const REINTENTO_CUENTA_MS = 3_000;
export const AZAR_DEL_REINTENTO_CUENTA = 0.2;

/**
 * Una lectura que vale la pena repetir: lo que pasa solo y, además, lo que no se pudo leer (el portal del wifi da un 200
 * que no es de la API, un cuerpo se corta). Un 4xx que el servidor dio con su razón no cambia por insistir.
 */
const seRepite = (error: unknown): boolean =>
  esTransitorio(error) || (claseDeError(error) === 'generico' && !(error instanceof ErrorApi && error.estado >= 400 && error.estado < 500));

/** El estado de mi cuenta según la mesa: `armando`/`listo` pidiendo, o ya cerrada o pagada. */
export function estadoDeMiCuenta(estado: SesionEstado | null): 'pidiendo' | 'cuenta_cerrada' | 'pagada' {
  const yo = estado?.miembros.find((m) => m.id === estado.yo)?.estado;
  return yo === 'cuenta_cerrada' || yo === 'pagada' ? yo : 'pidiendo';
}

/**
 * La cuenta del comensal. La verdad está en el servidor: llega con `GET /p/cuenta` (con su ETag) cada vez que el
 * canal entrega un estado nuevo de la mesa y la cuenta se ve, ya está cerrada o «Mi orden» enseña rondas, y con la
 * respuesta de cada acción.
 * Una cuenta que sólo cambia por el personal (la cerró, validó el pago) cambia el ETag de la mesa y llega igual.
 */
export function useCuenta({ estado, servicio, activa, ordenALaVista = false, alCerrarse, alSalirDeLaMesa }: PropsUseCuenta) {
  const [cuenta, setCuenta] = useState<CuentaComensal | null>(null);
  const [cargando, setCargando] = useState(false);
  /** `deLectura`: es de una lectura que falló. Si no, es de algo que la persona quiso hacer, y `vista` es la cuenta que veía. */
  const [visto, setAviso] = useState<{ aviso: AvisoCuenta; deLectura: boolean; vista?: string } | null>(null);
  /** La última lectura que terminó contestó bien: sin eso, lo que se pidió en cada ronda puede ser de antes. */
  const [leida, setLeida] = useState(true);
  /** La última lectura falló por algo que se repite (`seRepite`). */
  const [fallida, setFallida] = useState(false);
  /** Hay un «Yo pago la de Ana» sin saber: mi cuenta tiene que leerse aunque su hoja no se vea. */
  const [vigilada, vigilar] = useState(false);
  /** Lo mismo que `fallida`, sin esperar al pintado; y antes de cuándo no sale la repetición (`Retry-After`). */
  const pendiente = useRef(false);
  const noAntes = useRef(0);
  /** Lecturas pedidas (sólo se aplica la última) y las que siguen en camino. */
  const pedidas = useRef(0);
  const leyendo = useRef(0);
  const etag = useRef<string | null>(null);
  const enCurso = useRef(false);
  /** Lo mismo que `enCurso`, para pintarlo: un botón que paga se ve ocupado en vez de no responder. */
  const [ocupado, setOcupado] = useState(false);
  /** Va en camino el «Cerrar mi cuenta» de esta persona. */
  const [cerrando, setCerrando] = useState(false);
  /** Sube al empezar y al terminar cada acción: una lectura pedida antes de ellas llega vieja y no se pinta. */
  const secuencia = useRef(0);
  /** Sube en cada reapertura: la respuesta de una acción que salió antes ya no dice cómo está la cuenta. */
  const reaperturas = useRef(0);
  const vivo = useRef(true);
  const alCerrarseRef = useRef(alCerrarse);
  alCerrarseRef.current = alCerrarse;
  const alSalirRef = useRef(alSalirDeLaMesa);
  alSalirRef.current = alSalirDeLaMesa;
  const yo = estado?.yo ?? null;
  const miCuenta = estadoDeMiCuenta(estado);
  const miCuentaRef = useRef(miCuenta);
  miCuentaRef.current = miCuenta;
  const leer = activa || miCuenta !== 'pidiendo';
  const rondasALaVista = ordenALaVista && (estado?.comandas?.length ?? 0) > 0;
  // Lo respondido a la persona vale mientras la cuenta sea la de `vista`: con otra a la vista, «sigue como estaba» sería
  // falso (la respuesta se perdió y sí se hizo, o la cerró alguien más).
  const firma = JSON.stringify(cuenta);
  const firmaRef = useRef(firma);
  firmaRef.current = firma;
  if (visto && !visto.deLectura && visto.vista !== firma) setAviso(null);

  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);

  // Otra persona en este teléfono (reentrada): nada de la cuenta anterior se queda, ni lo que iba en camino.
  useEffect(() => {
    secuencia.current += 1;
    setCuenta(null);
    setAviso(null);
    etag.current = null;
  }, [yo]);

  // Reabierta: lo leído decía «cerrada». Si la lectura siguiente fallara, la hoja lo seguiría diciendo de una cuenta abierta.
  const venia = useRef(miCuenta);
  useEffect(() => {
    if (miCuenta === 'pidiendo' && venia.current !== 'pidiendo') {
      secuencia.current += 1; // una lectura pedida antes de reabrir llega vieja
      reaperturas.current += 1;
      etag.current = null;
      setCuenta(null);
    }
    venia.current = miCuenta;
  }, [miCuenta]);

  // Lo que se le respondió a la persona se va al cerrar la hoja y al abrirla: lo que falló con ella cerrada no ha de salirle
  // mucho después.
  useEffect(() => setAviso((v) => (v?.deLectura ? v : null)), [activa]);

  /** Lo que se hace con un fallo que no es propio de la acción: 410, 403, 401 y el pase de otra mesa son de la mesa. */
  const alFallar = useCallback((error: unknown): AvisoCuenta | null => {
    const clase = claseDeError(error);
    if (clase === 'cerrada') {
      alCerrarseRef.current?.();
      return null;
    }
    if (clase === 'fuera_de_la_mesa') {
      alSalirRef.current?.();
      return null;
    }
    if (clase === 'mesa_cambiada') return null; // lo dice y lo resuelve la entrada (AC-34.7)
    if (clase === 'sin_conexion') return 'sin_conexion';
    if (clase === 'limite') return 'limite';
    if (clase === 'credencial') return 'credencial';
    return 'generico';
  }, []);

  const refrescar = useCallback(async (): Promise<void> => {
    const mia = secuencia.current;
    const turno = ++pedidas.current;
    leyendo.current += 1;
    try {
      const r = await servicio.obtener(etag.current);
      // Con otra pedida después, o una acción de por medio, lo de ésta ya es viejo.
      if (!vivo.current || turno !== pedidas.current || mia !== secuencia.current) return;
      // Una lectura que contesta sólo quita lo que dijo otra lectura, y lo de la credencial: la respuesta a la persona se queda.
      setAviso((v) => (v?.deLectura || v?.aviso === 'credencial' ? null : v));
      pendiente.current = false;
      noAntes.current = 0;
      setFallida(false);
      setLeida(true);
      if (!r.sinCambios) {
        etag.current = r.etag;
        setCuenta(r.cuenta);
      }
    } catch (error) {
      if (!vivo.current || turno !== pedidas.current) return;
      setLeida(false);
      const a = alFallar(error);
      // Ni la sustituye una que falla: la siguiente que contestara se la llevaría.
      if (a) setAviso((v) => (v && !v.deLectura ? v : { aviso: a, deLectura: true }));
      const pidio = error instanceof ErrorApi ? error.reintentarEn : null;
      if (pidio) noAntes.current = Math.max(noAntes.current, performance.now() + Math.min(pidio * 1000, SONDEO_RETRY_AFTER_MAX_MS));
      pendiente.current = seRepite(error);
      setFallida(pendiente.current);
    } finally {
      leyendo.current -= 1;
    }
  }, [servicio, alFallar]);

  // Con la cuenta a la vista (o cerrada), cada estado nuevo de la mesa vuelve a preguntar (304 si no cambió).
  useEffect(() => {
    if (!leer || !estado) return;
    let vigente = true;
    setCargando(true);
    void refrescar().finally(() => vigente && vivo.current && setCargando(false));
    return () => {
      vigente = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `estado` es lo que cambia con cada aviso del canal
  }, [leer, estado, refrescar]);

  // AC-12.7: con las rondas a la vista se vuelve a preguntar. Va aparte de `leer` para que abrir la cuenta desde «Mi orden»
  // la siga leyendo, y después del efecto de reapertura, que descarta lo leído antes.
  const rondas = rondasALaVista && !leer && estado ? JSON.stringify(estado.comandas?.map((c) => [c.id, c.estado])) : null;
  useLecturaDeLasRondas(rondas, estado, refrescar);
  useLecturaPorComandaNueva(yo, estado?.comandas, leer || ordenALaVista, refrescar);

  // T-4.57: una lectura fallida se repite sola cuando sin ella se queda algo en falso, porque el canal no vuelve a avisar:
  // con la cuenta cerrada no se sabe quién la cerró (el teléfono que despierta con la red a medias), con el pago validado
  // la hoja seguiría diciendo «por pagar», y con la hoja abierta el aviso se quedaría puesto (T-4.96).
  const reintenta = fallida && (activa || rondasALaVista || miCuenta !== 'pidiendo' || vigilada);
  useEffect(() => {
    if (!reintenta) return;
    const faltaS = () => Math.max(0, noAntes.current - performance.now()) / 1000;
    const sondeo = iniciarSondeo({
      cada: REINTENTO_CUENTA_MS,
      azar: AZAR_DEL_REINTENTO_CUENTA,
      primeraLecturaTrasCada: true,
      // `Retry-After` se respeta, también el del fallo que arrancó esto, sin dejar de espaciar (el 503 pide 2 s).
      retryAfterComoMinimo: true,
      pedidoAlEmpezarS: faltaS(),
      // Nunca dice `detenida`: lo apaga el efecto. Si lo dijera, una que contesta y otra que falla en el mismo pintado lo
      // dejarían muerto con el aviso puesto.
      leer: async () => {
        // Con una acción o una lectura en camino no sale ninguna: su respuesta trae la cuenta.
        if (pendiente.current && !enCurso.current && leyendo.current === 0 && faltaS() === 0) await refrescar();
        return { tipo: 'fallo', reintentarEnS: faltaS() };
      },
    });
    return () => sondeo.detener();
  }, [reintenta, refrescar]);

  /** Una acción con candado: un doble toque no sale dos veces. La respuesta es la cuenta nueva. */
  const accion = useCallback(
    async (llamar: () => Promise<CuentaComensal>, traducir: (error: unknown) => ResultadoCuenta | null, sola = false, cierra = false): Promise<ResultadoCuenta> => {
      if (enCurso.current) return { ok: false, motivo: 'ocupado' };
      enCurso.current = true;
      setOcupado(true);
      secuencia.current += 1;
      // Lo que se repite solo no borra lo que se le contestó a la persona por otra cosa.
      if (!sola) setAviso(null);
      const epoca = reaperturas.current;
      const alTocar = firmaRef.current;
      if (cierra) setCerrando(true);
      let contestada = false;
      try {
        const nueva = await llamar();
        contestada = true;
        // Reabierta mientras iba: la respuesta es de antes y no se pinta.
        if (vivo.current && epoca === reaperturas.current) setCuenta(nueva);
        // El ETag guardado era de la cuenta anterior: la siguiente lectura la trae completa.
        etag.current = null;
        return { ok: true, cuenta: nueva };
      } catch (error) {
        const propio = traducir(error);
        if (propio) return propio;
        const a = alFallar(error);
        if (a && vivo.current) {
          // Un 4xx (salvo el 408) dice que no se hizo: se dice aunque la cuenta haya cambiado por otra cosa en el camino.
          // Sin esa certeza vale la que se veía al tocar: con otra a la vista, pudo haberse hecho.
          const noSeHizo = error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408;
          setAviso({ aviso: a, deLectura: false, vista: noSeHizo ? firmaRef.current : alTocar });
        }
        return { ok: false, motivo: a ?? 'generico' };
      } finally {
        secuencia.current += 1;
        enCurso.current = false;
        if (vivo.current) {
          setOcupado(false);
          if (cierra) setCerrando(false);
        }
        // Ya con la secuencia al día: lo leído mientras la acción iba pudo descartarse (también la de un cierre sin respuesta).
        if (epoca !== reaperturas.current || (cierra && !contestada && miCuentaRef.current !== 'pidiendo')) void refrescar();
      }
    },
    [alFallar, refrescar],
  );

  const codigoDe = (error: unknown) => (error instanceof ErrorApi ? error.codigo : '');

  /** Cierra mi cuenta con la propina declarada (`null` = sin elegir). Con platillos sin confirmar pregunta (AC-29.3). */
  const cerrar = useCallback(
    (propinaCentavos: number | null, pendientes: PendientesAlCerrar | null = null) =>
      accion(
        () => servicio.cerrar(propinaCentavos, pendientes),
        (error) => {
          const codigo = codigoDe(error);
          if (codigo === 'PENDIENTES_SIN_CONFIRMAR') return { ok: false, motivo: 'pendientes' };
          if (codigo === 'PLATILLO_NO_DISPONIBLE') {
            const ids = (error as ErrorApi).detalles.item_ids;
            return { ok: false, motivo: 'fuera_del_menu', itemIds: Array.isArray(ids) ? ids.map(String) : [] };
          }
          if (codigo === 'CUENTA_EN_LA_MESA') return { ok: false, motivo: 'cuenta_en_la_mesa' };
          if (codigo === 'TOTAL_FUERA_DE_RANGO') return { ok: false, motivo: 'rango' };
          return null;
        },
        false,
        true,
      ),
    [accion, servicio],
  );

  /** Cambia la propina declarada hasta que el personal valide el pago (AC-37.8). */
  const cambiarPropina = useCallback(
    (propinaCentavos: number, como?: ComoSale) =>
      accion(
        () => servicio.cambiarPropina(propinaCentavos, como),
        (error) => {
          const codigo = codigoDe(error);
          if (codigo === 'PAGO_YA_VALIDADO') {
            // La cuenta cambió por el personal: se vuelve a leer para pintar «pago validado».
            etag.current = null;
            // Tras el `finally` de la acción (que sube la secuencia): si no, esta lectura nacería vieja y se descartaría.
            queueMicrotask(() => void refrescar());
            return { ok: false, motivo: 'pago_validado' };
          }
          if (codigo === 'CUENTA_ABIERTA') return { ok: false, motivo: 'cuenta_abierta' };
          if (codigo === 'TOTAL_FUERA_DE_RANGO') return { ok: false, motivo: 'rango' };
          return null;
        },
      ),
    [accion, servicio, refrescar],
  );

  /** «Ya pagué»: un aviso al personal, no un pago (AC-29.7). */
  const yaPague = useCallback(
    () =>
      accion(
        () => servicio.yaPague(),
        (error) => (codigoDe(error) === 'CUENTA_ABIERTA' ? { ok: false, motivo: 'cuenta_abierta' } : null),
      ),
    [accion, servicio],
  );

  /**
   * «Yo pago la de Ana» (AC-31.14 a AC-31.16): con el total que se vio. Lo que no deja saber si se hizo no sale como aviso
   * («tu cuenta sigue como estaba» sería afirmarlo): lo cuenta quien llama.
   */
  const tomar = useCallback(
    (miembroId: string, totalVistoCentavos: number, sola = false) =>
      accion(
        () => servicio.tomarCuenta(miembroId, totalVistoCentavos),
        (error) => {
          const codigo = codigoDe(error);
          const detalles = error instanceof ErrorApi ? (error.detalles as Record<string, unknown>) : {};
          if (codigo === 'TOTAL_CAMBIADO' && typeof detalles.total_centavos === 'number') return { ok: false, motivo: 'total_cambiado', totalCentavos: detalles.total_centavos };
          if (codigo === 'CUENTA_YA_TOMADA') {
            const paga = (detalles.la_paga ?? {}) as { miembro_id?: string; alias?: string };
            return { ok: false, motivo: 'ya_tomada', laPaga: { miembroId: paga.miembro_id ?? '', alias: paga.alias ?? 'Otra persona' } };
          }
          if (codigo === 'MIEMBRO_NO_ENCONTRADO') return { ok: false, motivo: 'no_esta' };
          if (codigo === 'PAGO_YA_VALIDADO') {
            etag.current = null;
            queueMicrotask(() => void refrescar());
            return { ok: false, motivo: 'pago_validado' };
          }
          if (codigo === 'TOTAL_FUERA_DE_RANGO') return { ok: false, motivo: 'rango' };
          const reintentarEn = error instanceof ErrorApi ? error.reintentarEn : null;
          const clase = claseDeError(error);
          if (clase === 'limite') return { ok: false, motivo: 'limite', reintentarEn };
          // `ERROR_INTERNO` con 4xx es como `aErrorApi` llama a un cuerpo sin la envoltura de Carta.
          if (codigo === 'ERROR_INTERNO' && error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408) return { ok: false, motivo: 'generico', sinEnvoltura: true };
          // Sin respuesta, 408, 5xx o un 200 que no se deja leer: la petición pudo llegar.
          if (!(error instanceof ErrorApi) || error.estado < 400 || error.estado === 408 || error.estado >= 500) return { ok: false, motivo: 'sin_respuesta', reintentarEn };
          // Un rechazo sin más lo cuenta la confirmación: el aviso de la cuenta lo diría dos veces.
          return clase === 'generico' ? { ok: false, motivo: 'generico' } : null;
        },
        sola,
      ),
    [accion, servicio, refrescar],
  );

  /** Lo que se pinta debajo de cada ronda: sólo si la última lectura contestó (200 o 304). */
  const partidasAlDia = leida ? cuenta?.partidas : undefined;

  // T-4.131: con la mesa diciendo que mi cuenta ya no está «pidiendo», lo leído así es de antes (la cerró el personal y su
  // lectura no llegó o falló): es una cuenta sin leer. Salvo mientras va mi «Cerrar», cuyo botón no se desmonta.
  const vieja = cuenta?.estado === 'pidiendo' && miCuenta !== 'pidiendo' && !cerrando;

  return { cuenta: vieja ? null : cuenta, partidasAlDia, cargando, aviso: visto?.aviso ?? null, avisoDeLectura: visto?.deLectura ?? false, miCuenta, ocupado, cerrar, cambiarPropina, yaPague, tomar, refrescar, vigilar };
}

export type ControladorCuenta = ReturnType<typeof useCuenta>;

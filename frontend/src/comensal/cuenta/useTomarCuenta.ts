import { useEffect, useRef, useState } from 'react';

import { iniciarSondeo } from '../../compartido/eventos/sondeo';
import type { SesionEstado } from '../entrada/servicio';
import { iniciarRepeticion } from '../entrada/repetirCambio';
import { miNombreRepetido, nombresDeLaMesa, type Nombres } from './nombres';
import type { Partida } from './servicioCuenta';
import type { ControladorCuenta, ResultadoCuenta } from './useCuenta';

export type CuentaQueQuedo = NonNullable<SesionEstado['cuentas_en_la_mesa']>[number];

/** Un «Yo pago la de Ana» sin respuesta: `en_duda` se repite solo; `sin_saber`, pasado el plazo, espera otro toque. */
export interface Intento {
  miembroId: string;
  /** El total que la persona vio al tocar: es el que viaja en toda repetición. */
  totalCentavos: number;
  situacion: 'en_duda' | 'sin_saber';
}

export type ResultadoDeTomar =
  | { tipo: 'tomada'; nombre: string }
  | { tipo: 'la_paga'; nombre: string; paga: string }
  | { tipo: 'ya_no_esta'; nombre: string }
  | { tipo: 'cambio'; nombre: string }
  /** «Ya no quiero pagarla»: se dejó de insistir sin saber si había pasado. */
  | { tipo: 'dejado'; miembroId: string }
  | { tipo: 'pago_validado' }
  | { tipo: 'rango' }
  /** No se intentó (429) o el servidor lo rechazó sin más: la confirmación sigue a la vista y se puede volver a tocar. */
  | { tipo: 'limite' }
  | { tipo: 'generico' };

/** Cada cuánto se vuelve a pedir la mesa si el detalle del total nuevo no llegó (retrocede hasta 30 s) [supuesto]. */
const RELEER_DETALLE_MS = 3_000;

interface Props {
  /** El estado de la mesa que entrega el canal; `null` sin mesa o antes de la primera lectura. */
  estado: SesionEstado | null;
  /** Se está en la mesa: fuera de ella (cerrada, salida) no queda nada a medias ni se repite. */
  enLaMesa: boolean;
  tomar: ControladorCuenta['tomar'];
  releer: () => Promise<number | null>;
  releerCuenta: () => Promise<unknown>;
  /** Las partidas de mi cuenta: si ya trae las de quien se quiso pagar, se hizo. */
  partidas: readonly Partida[] | undefined;
  /** Cómo está mi cuenta: al cerrarse, «ya puedes cerrar la tuya» deja de venir al caso. */
  miCuenta: ControladorCuenta['miCuenta'];
  /** Otra acción de mi cuenta va en camino. */
  ocupado: boolean;
}

/**
 * «Yo pago la de Ana» (T-4.53). Vive por encima de las hojas: cerrar una con la respuesta en camino no la pierde. El total y los
 * platillos son los del servidor (`cuentas_en_la_mesa`), nunca una suma de aquí.
 */
export function useTomarCuenta({ estado, enLaMesa, tomar, releer, releerCuenta, partidas, miCuenta, ocupado }: Props) {
  const [confirmando, setConfirmando] = useState<{ cuenta: CuentaQueQuedo; totalInicial: number } | null>(null);
  const [intento, setIntento] = useState<Intento | null>(null);
  const [resultado, setResultado] = useState<{ n: number; r: ResultadoDeTomar } | null>(null);
  /** Las que este teléfono ya sabe resueltas: no se vuelven a ofrecer mientras el estado llega atrasado. */
  const [resueltas, setResueltas] = useState<ReadonlySet<string>>(() => new Set());
  /** El total que dio un `TOTAL_CAMBIADO` y el estado que había entonces: hasta que llegue otro, no se sabe de qué es ese total. */
  const [rechazo, setRechazo] = useState<{ miembroId: string; totalCentavos: number; visto: SesionEstado | null } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [repeticion, setRepeticion] = useState<{ n: number; desde: number; alInstante: boolean; pedidaS: number | null } | null>(null);

  const cuentas = (estado?.cuentas_en_la_mesa ?? []).filter((c) => !resueltas.has(c.miembro_id));
  const nombres = nombresDeLaMesa(estado?.miembros ?? []);
  /** Los nombres de la mesa la última vez que cada cuenta estuvo en ella: después se la nombra como se la vio. */
  const vistos = useRef(new Map<string, Nombres>());
  for (const c of cuentas) vistos.current.set(c.miembro_id, nombres);
  const nombrar = (miembroId: string) => vistos.current.get(miembroId)?.get(miembroId) ?? 'esa persona';

  const actual = confirmando ? cuentas.find((c) => c.miembro_id === confirmando.cuenta.miembro_id) : undefined;
  // Lo último que se supo de la que se está confirmando, para pintarla mientras se comprueba.
  if (actual && confirmando && actual !== confirmando.cuenta) setConfirmando({ ...confirmando, cuenta: actual });

  /** Sube con cada reinicio: lo que se esperaba ya no es de quien está delante. */
  const tanda = useRef(0);
  const reiniciar = () => {
    tanda.current += 1;
    vistos.current = new Map();
    setConfirmando(null);
    setIntento(null);
    setResultado(null);
    setResueltas(new Set());
    setRechazo(null);
    setEnviando(false);
    setRepeticion(null);
  };
  // Otra persona o otra sesión en este teléfono: nada de lo anterior se queda. Sin estado (un instante al reentrar) se espera.
  const quien = estado ? `${estado.id}:${estado.yo}` : null;
  const [deQuien, setDeQuien] = useState(quien);
  if (quien !== null && quien !== deQuien) {
    setDeQuien(quien);
    if (deQuien !== null) reiniciar();
  }
  const [estaba, setEstaba] = useState(enLaMesa);
  if (enLaMesa !== estaba) {
    setEstaba(enLaMesa);
    if (!enLaMesa) reiniciar();
  }

  const [venia, setVenia] = useState(miCuenta);
  if (miCuenta !== venia) {
    setVenia(miCuenta);
    if (resultado?.r.tipo === 'tomada') setResultado(null);
  }

  const anotar = (r: ResultadoDeTomar) => setResultado((previo) => ({ n: (previo?.n ?? 0) + 1, r }));
  const resolver = (miembroId: string) => setResueltas((previas) => new Set(previas).add(miembroId));
  // Entre tanto puede estarse confirmando otra: ésa no se cierra.
  const cerrarLaDe = (miembroId: string) => setConfirmando((c) => (c?.cuenta.miembro_id === miembroId ? null : c));
  const dejarDeRepetir = () => {
    setRepeticion(null);
    setEnviando(false);
    setIntento(null);
  };

  function darPorTomada(miembroId: string) {
    dejarDeRepetir();
    setRechazo(null);
    resolver(miembroId);
    cerrarLaDe(miembroId);
    anotar({ tipo: 'tomada', nombre: nombrar(miembroId) });
    void releer();
  }

  // Sin respuesta, pero mi cuenta ya trae sus platillos: se hizo, y no hace falta preguntar más (también tras dejarlo).
  // Vale porque cada cargo tiene un solo responsable: si algún día se parten platillos, uno de Ana podría estar en mi
  // cuenta antes de pagar la suya.
  const enDuda = intento?.miembroId ?? (resultado?.r.tipo === 'dejado' ? resultado.r.miembroId : null);
  const yaEnLaMia = enDuda !== null && Boolean(partidas?.some((p) => p.pidio === enDuda));
  useEffect(() => {
    if (yaEnLaMia && enDuda !== null) darPorTomada(enDuda);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `yaEnLaMia` es el suceso
  }, [yaEnLaMia]);
  // Mientras hay duda, cada estado nuevo de la mesa relee mi cuenta, se vea o no su hoja.
  const comprobando = intento?.miembroId ?? null;
  useEffect(() => {
    if (comprobando !== null) void releerCuenta();
  }, [comprobando, estado, releerCuenta]);

  // La que se miraba dejó la mesa sin que este teléfono hiciera nada (la pasaron, la cancelaron, la tomó otro): se dice.
  const seFue = confirmando !== null && estado !== null && !actual && !intento && !enviando;
  useEffect(() => {
    if (!seFue || !confirmando) return;
    setConfirmando(null);
    setRechazo(null);
    anotar({ tipo: 'ya_no_esta', nombre: nombrar(confirmando.cuenta.miembro_id) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `seFue` es el suceso
  }, [seFue]);

  type Enviado = Omit<Intento, 'situacion'>;
  function contestado(i: Enviado, r: ResultadoCuenta) {
    setIntento(null);
    const nombre = nombrar(i.miembroId);
    if (r.ok) darPorTomada(i.miembroId);
    else if (r.motivo === 'total_cambiado') {
      // Con la confirmación delante se enseña ahí; si ya se había ido de ella, se avisa y la tarjeta trae el total nuevo.
      if (confirmando?.cuenta.miembro_id === i.miembroId) setRechazo({ miembroId: i.miembroId, totalCentavos: r.totalCentavos, visto: estado });
      else anotar({ tipo: 'cambio', nombre });
      void releer();
    } else if (r.motivo === 'ya_tomada') {
      resolver(i.miembroId);
      cerrarLaDe(i.miembroId);
      anotar({ tipo: 'la_paga', nombre, paga: vistos.current.get(i.miembroId)?.get(r.laPaga.miembroId) ?? r.laPaga.alias });
      void releer();
    } else if (r.motivo === 'no_esta') {
      resolver(i.miembroId);
      cerrarLaDe(i.miembroId);
      anotar({ tipo: 'ya_no_esta', nombre });
      void releer();
    } else if (r.motivo === 'pago_validado' || r.motivo === 'rango') {
      cerrarLaDe(i.miembroId);
      anotar({ tipo: r.motivo });
    } else if (r.motivo === 'limite') anotar({ tipo: 'limite' });
    else if (r.motivo === 'generico') anotar({ tipo: 'generico' }); // con 401 habla el aviso de la cuenta; 403 y 410 cambian de pantalla
  }

  // La repetición lee siempre lo último: se arranca una vez y vive entre pinturas.
  const vigente = useRef({ tomar, contestado, intento });
  vigente.current = { tomar, contestado, intento };
  useEffect(() => {
    if (!repeticion) return;
    const i = vigente.current.intento;
    if (!i) return;
    const r = iniciarRepeticion<ResultadoCuenta>({
      desde: repeticion.desde,
      alInstante: repeticion.alInstante,
      pedidaS: repeticion.pedidaS,
      // Sin `Idempotency-Key`: el servidor reconoce que ya la tiene esta persona y contesta 200.
      repetir: async () => {
        const respuesta = await vigente.current.tomar(i.miembroId, i.totalCentavos);
        // Otra acción de la cuenta iba en camino (ésta no salió) o contestó alguien que no es Carta: de la de antes se sigue
        // sin saber.
        const noContesta = !respuesta.ok && (respuesta.motivo === 'ocupado' || 'sinEnvoltura' in respuesta);
        return noContesta ? { ok: false, motivo: 'sin_respuesta', reintentarEn: null } : respuesta;
      },
      alEnviar: setEnviando,
      alContestar: (respuesta) => {
        setRepeticion(null);
        vigente.current.contestado(i, respuesta);
      },
      alVencer: () => {
        setRepeticion(null);
        setEnviando(false);
        setIntento({ ...i, situacion: 'sin_saber' });
      },
    });
    return () => r.detener();
  }, [repeticion]);

  async function pagar(totalCentavos: number) {
    if (!confirmando || intento || enviando) return;
    const i: Enviado = { miembroId: confirmando.cuenta.miembro_id, totalCentavos };
    const desde = Date.now();
    const mia = tanda.current;
    setResultado(null);
    setRechazo(null);
    setEnviando(true);
    const r = await vigente.current.tomar(i.miembroId, i.totalCentavos);
    if (mia !== tanda.current) return; // salió de la mesa o ya es otra persona: no se repite nada suyo
    setEnviando(false);
    if (!r.ok && r.motivo === 'sin_respuesta') {
      setIntento({ ...i, situacion: 'en_duda' });
      setRepeticion((previa) => ({ n: (previa?.n ?? 0) + 1, desde, alInstante: false, pedidaS: r.reintentarEn }));
    } else vigente.current.contestado(i, r);
  }

  /** «Intentar ahora»: el mismo pago, con el mismo total que se vio. */
  function intentarAhora() {
    if (!intento || enviando) return;
    setIntento({ ...intento, situacion: 'en_duda' });
    setRepeticion((previa) => ({ n: (previa?.n ?? 0) + 1, desde: Date.now(), alInstante: true, pedidaS: null }));
  }

  /** «Ya no quiero pagarla»: no sale nada más. Lo que ya se había mandado pudo hacerse: se relee para verlo. */
  function dejar() {
    if (!intento) return;
    const { miembroId } = intento;
    if (partidas?.some((p) => p.pidio === miembroId)) return darPorTomada(miembroId);
    dejarDeRepetir();
    cerrarLaDe(miembroId);
    anotar({ tipo: 'dejado', miembroId });
    void releer();
    void releerCuenta();
  }

  // El total nuevo llegó sin su detalle: mientras la mesa a la vista no sume eso, no se paga, y se vuelve a pedir.
  const sinVer = rechazo !== null && rechazo.miembroId === confirmando?.cuenta.miembro_id && rechazo.visto === estado && rechazo.totalCentavos !== confirmando.cuenta.total_centavos;
  useEffect(() => {
    if (!sinVer) return;
    const sondeo = iniciarSondeo({
      cada: RELEER_DETALLE_MS,
      azar: 0.2,
      primeraLecturaTrasCada: true, // `contestado` acaba de pedirla
      retryAfterComoMinimo: true,
      leer: async () => ({ tipo: 'fallo', reintentarEnS: await releer() }),
    });
    return () => sondeo.detener();
  }, [sinVer, releer]);

  return {
    cuentas,
    nombres,
    miNombre: estado ? miNombreRepetido(estado, cuentas) : null,
    confirmando: confirmando ? { ...confirmando, nombre: nombrar(confirmando.cuenta.miembro_id) } : null,
    /** El total de la confirmación y si todavía falta el detalle que lo acompaña. */
    total: confirmando ? (sinVer ? rechazo.totalCentavos : confirmando.cuenta.total_centavos) : 0,
    sinVer,
    intento: intento ? { ...intento, nombre: nombrar(intento.miembroId) } : null,
    enviando,
    ocupado,
    resultado,
    elegir(miembroId: string) {
      const cuenta = cuentas.find((c) => c.miembro_id === miembroId);
      if (!cuenta || intento || enviando) return; // de una en una
      setResultado(null);
      setRechazo(null);
      setConfirmando({ cuenta, totalInicial: cuenta.total_centavos });
    },
    volver() {
      setConfirmando(null);
      setRechazo(null);
      // «Vamos un poco rápido» era de la confirmación; fuera de ella no dice de qué habla.
      setResultado((previo) => (previo && (previo.r.tipo === 'limite' || previo.r.tipo === 'generico') ? null : previo));
    },
    olvidarResultado: () => setResultado(null),
    releerMesa: () => void releer(),
    pagar,
    intentarAhora,
    dejar,
  };
}

export type ControladorTomar = ReturnType<typeof useTomarCuenta>;

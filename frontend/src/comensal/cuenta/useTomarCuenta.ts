import { useEffect, useRef, useState } from 'react';

import { iniciarSondeo } from '../../compartido/eventos/sondeo';
import type { Relectura, SesionEstado } from '../entrada/servicio';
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
  | { tipo: 'dejado' }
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
  releer: () => Promise<Relectura>;
  releerCuenta: () => Promise<unknown>;
  /** Hay un pago sin saber: una lectura fallida de mi cuenta se repite sola. */
  vigilar: (hayDuda: boolean) => void;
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
export function useTomarCuenta({ estado, enLaMesa, tomar, releer, releerCuenta, vigilar, partidas, miCuenta, ocupado }: Props) {
  const [confirmando, setConfirmando] = useState<{ cuenta: CuentaQueQuedo; totalInicial: number } | null>(null);
  const [intento, setIntento] = useState<Intento | null>(null);
  const [resultado, setResultado] = useState<{ n: number; r: ResultadoDeTomar; miembroId: string } | null>(null);
  /** Las que se dejaron con «Ya no quiero pagarla»: pudieron pasar. Sólo se olvidan al reiniciar. */
  const [dejadas, setDejadas] = useState<ReadonlySet<string>>(() => new Set());
  /** Las dejadas que sí pasaron a mi cuenta y la persona todavía no dio por vistas. */
  const [pasadas, setPasadas] = useState<readonly { miembroId: string; nombre: string }[]>([]);
  /** La cuenta del primer envío que va en camino: su respuesta dice qué pasó. */
  const [enCamino, setEnCamino] = useState<string | null>(null);
  /** Las que este teléfono ya sabe resueltas: no se vuelven a ofrecer mientras el estado llega atrasado. */
  const [resueltas, setResueltas] = useState<ReadonlySet<string>>(() => new Set());
  /** El total que dio un `TOTAL_CAMBIADO` y el estado que había entonces: hasta que llegue otro, no se sabe de qué es ese total. */
  const [rechazo, setRechazo] = useState<{ miembroId: string; totalCentavos: number; visto: SesionEstado | null } | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [repeticion, setRepeticion] = useState<{ n: number; desde: number; alInstante: boolean; pedidaS: number | null; /** La de ese toque: lleva la mesa que se veía (AC-34.7). */ tomar: Props['tomar'] } | null>(null);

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
    setDejadas(new Set());
    setPasadas([]);
    setEnCamino(null);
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

  const anotar = (r: ResultadoDeTomar, miembroId: string) => setResultado((previo) => ({ n: (previo?.n ?? 0) + 1, r, miembroId }));
  const resolver = (miembroId: string) => setResueltas((previas) => new Set(previas).add(miembroId));
  // Entre tanto puede estarse confirmando otra: ésa no se cierra.
  const cerrarLaDe = (miembroId: string) => setConfirmando((c) => (c?.cuenta.miembro_id === miembroId ? null : c));
  const dejarDeRepetir = () => {
    setRepeticion(null);
    setEnviando(false);
    setIntento(null);
  };

  /** `pedida`: se está pagando ahora. Si no, es una que se había dejado, y lo de ahora (otro pago a medias) no se toca. */
  function darPorTomada(miembroId: string, pedida: boolean) {
    if (intento?.miembroId === miembroId) dejarDeRepetir();
    setRechazo((r) => (r?.miembroId === miembroId ? null : r));
    resolver(miembroId);
    cerrarLaDe(miembroId);
    const nombre = nombrar(miembroId);
    if (pedida) anotar({ tipo: 'tomada', nombre }, miembroId);
    else {
      setResultado((previo) => (previo?.miembroId === miembroId ? null : previo));
      setPasadas((previas) => [...previas, { miembroId, nombre }]);
    }
    void releer();
  }

  // Sin respuesta, pero mi cuenta ya trae sus platillos: se hizo, y no hace falta preguntar más (también tras dejarlo).
  // Vale porque cada cargo tiene un solo responsable: si algún día se parten platillos, uno de Ana podría estar en mi
  // cuenta antes de pagar la suya.
  const enLaMia = (miembroId: string) => Boolean(partidas?.some((p) => p.pidio === miembroId));
  const enDuda = [...new Set([...dejadas, ...(intento ? [intento.miembroId] : [])])].filter((id) => !resueltas.has(id));
  const llegadas = enDuda.filter((id) => id !== enCamino && enLaMia(id));
  useEffect(() => {
    for (const id of llegadas) darPorTomada(id, intento?.miembroId === id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- que lleguen es el suceso
  }, [llegadas.join()]);
  // Mientras hay duda, cada estado nuevo de la mesa relee mi cuenta, se vea o no su hoja.
  const comprobando = intento?.miembroId ?? null;
  const hayDuda = enDuda.length > 0;
  useEffect(() => {
    if (hayDuda) void releerCuenta();
  }, [hayDuda, comprobando, estado, releerCuenta]);
  useEffect(() => vigilar(hayDuda), [hayDuda, vigilar]);

  // La que se miraba dejó la mesa sin que este teléfono hiciera nada (la pasaron, la cancelaron, la tomó otro): se dice.
  const seFue = confirmando !== null && estado !== null && !actual && !intento && !enviando;
  useEffect(() => {
    if (!seFue || !confirmando) return;
    const id = confirmando.cuenta.miembro_id;
    setConfirmando(null);
    setRechazo(null);
    anotar({ tipo: 'ya_no_esta', nombre: nombrar(id) }, id); // si resulta que está en la mía, su aviso lo borra
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `seFue` es el suceso
  }, [seFue]);

  type Enviado = Omit<Intento, 'situacion'>;
  function contestado(i: Enviado, r: ResultadoCuenta) {
    setIntento(null);
    const nombre = nombrar(i.miembroId);
    if (r.ok) darPorTomada(i.miembroId, true);
    else if (r.motivo === 'total_cambiado') {
      // Con la confirmación delante se enseña ahí; si ya se había ido de ella, se avisa y la tarjeta trae el total nuevo.
      if (confirmando?.cuenta.miembro_id === i.miembroId) setRechazo({ miembroId: i.miembroId, totalCentavos: r.totalCentavos, visto: estado });
      else anotar({ tipo: 'cambio', nombre }, i.miembroId);
      void releer();
    } else if (r.motivo === 'ya_tomada') {
      resolver(i.miembroId);
      cerrarLaDe(i.miembroId);
      anotar({ tipo: 'la_paga', nombre, paga: vistos.current.get(i.miembroId)?.get(r.laPaga.miembroId) ?? r.laPaga.alias }, i.miembroId);
      void releer();
    } else if (r.motivo === 'no_esta') {
      resolver(i.miembroId);
      cerrarLaDe(i.miembroId);
      anotar({ tipo: 'ya_no_esta', nombre }, i.miembroId);
      void releer();
    } else if (r.motivo === 'pago_validado' || r.motivo === 'rango') {
      cerrarLaDe(i.miembroId);
      anotar({ tipo: r.motivo }, i.miembroId);
    } else if (r.motivo === 'limite') anotar({ tipo: 'limite' }, i.miembroId);
    else if (r.motivo === 'generico') anotar({ tipo: 'generico' }, i.miembroId); // con 401 habla el aviso de la cuenta; 403 y 410 cambian de pantalla
  }

  // La repetición lee siempre lo último: se arranca una vez y vive entre pinturas.
  const vigente = useRef({ contestado, intento });
  vigente.current = { contestado, intento };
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
        const respuesta = await repeticion.tomar(i.miembroId, i.totalCentavos, true);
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
    setEnCamino(i.miembroId);
    const r = await tomar(i.miembroId, i.totalCentavos);
    if (mia !== tanda.current) return; // salió de la mesa o ya es otra persona: no se repite nada suyo
    setEnviando(false);
    setEnCamino(null);
    if (!r.ok && r.motivo === 'sin_respuesta') {
      setIntento({ ...i, situacion: 'en_duda' });
      setRepeticion((previa) => ({ n: (previa?.n ?? 0) + 1, desde, alInstante: false, pedidaS: r.reintentarEn, tomar }));
    } else vigente.current.contestado(i, r);
  }

  /** «Intentar ahora»: el mismo pago, con el mismo total que se vio. */
  function intentarAhora() {
    if (!intento || enviando) return;
    setIntento({ ...intento, situacion: 'en_duda' });
    setRepeticion((previa) => ({ n: (previa?.n ?? 0) + 1, desde: Date.now(), alInstante: true, pedidaS: null, tomar }));
  }

  /** «Ya no quiero pagarla»: no sale nada más. Lo que ya se había mandado pudo hacerse: se relee para verlo. */
  function dejar() {
    if (!intento) return;
    const { miembroId } = intento;
    dejarDeRepetir();
    cerrarLaDe(miembroId);
    setDejadas((previas) => new Set(previas).add(miembroId));
    anotar({ tipo: 'dejado' }, miembroId);
    void releer();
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
      leer: async () => ({ tipo: 'fallo', reintentarEnS: (await releer()).reintentarEnS }),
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
    dudaViva: hayDuda,
    pasadas,
    entendido: () => setPasadas([]),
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

import { useEffect, useRef, useState } from 'react';

import type { SesionEstado } from '../entrada/servicio';
import { iniciarRepeticion } from '../entrada/repetirCambio';
import { miNombreRepetido, nombresDeLaMesa, type Nombres } from './nombres';
import type { ControladorCuenta, ResultadoCuenta } from './useCuenta';

export type CuentaQueQuedo = NonNullable<SesionEstado['cuentas_en_la_mesa']>[number];

/** La cuenta que se está confirmando: lo que se vio al abrirla, para seguir nombrándola aunque ya no esté en la mesa. */
export interface Confirmacion {
  cuenta: CuentaQueQuedo;
  nombre: string;
  totalInicial: number;
  nombres: Nombres;
}

/** Un «Yo pago la de Ana» sin respuesta: `en_duda` se repite solo; `sin_saber`, pasado el plazo, espera otro toque. */
export interface Intento {
  miembroId: string;
  nombre: string;
  /** El total que la persona vio al tocar: es el que viaja en toda repetición. */
  totalCentavos: number;
  nombres: Nombres;
  situacion: 'en_duda' | 'sin_saber';
}

export type ResultadoDeTomar =
  | { tipo: 'tomada'; nombre: string }
  | { tipo: 'la_paga'; nombre: string; paga: string }
  | { tipo: 'ya_no_esta'; nombre: string }
  | { tipo: 'cambio'; nombre: string }
  | { tipo: 'pago_validado' }
  | { tipo: 'rango' }
  /** No se intentó (429) o el servidor lo rechazó sin más: la confirmación sigue a la vista y se puede volver a tocar. */
  | { tipo: 'limite' }
  | { tipo: 'generico' };

interface Props {
  /** El estado de la mesa que entrega el canal; `null` sin mesa o antes de la primera lectura. */
  estado: SesionEstado | null;
  /** Se está en la mesa: fuera de ella (cerrada, salida) no queda nada a medias ni se repite. */
  enLaMesa: boolean;
  tomar: ControladorCuenta['tomar'];
  releer: () => Promise<void>;
  /** Cómo está mi cuenta: al cerrarse, «ya puedes cerrar la tuya» deja de venir al caso. */
  miCuenta: ControladorCuenta['miCuenta'];
}

/**
 * «Yo pago la de Ana» (T-4.53). Vive por encima de las hojas: cerrar una con la respuesta en camino no la pierde. El total y los
 * platillos son los del servidor (`cuentas_en_la_mesa`), nunca una suma de aquí.
 */
export function useTomarCuenta({ estado, enLaMesa, tomar, releer, miCuenta }: Props) {
  const [confirmando, setConfirmando] = useState<Confirmacion | null>(null);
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
  const actual = confirmando ? cuentas.find((c) => c.miembro_id === confirmando.cuenta.miembro_id) : undefined;
  // Lo último que se supo de la que se está confirmando, para pintarla mientras se comprueba.
  if (actual && confirmando && actual !== confirmando.cuenta) setConfirmando({ ...confirmando, cuenta: actual });

  /** Sube con cada reinicio: lo que se esperaba ya no es de quien está delante. */
  const tanda = useRef(0);
  const reiniciar = () => {
    tanda.current += 1;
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

  // La que se miraba dejó la mesa sin que este teléfono hiciera nada (la pasaron, la cancelaron, la tomó otro): se dice.
  const seFue = confirmando !== null && estado !== null && !actual && !intento && !enviando;
  useEffect(() => {
    if (!seFue || !confirmando) return;
    setConfirmando(null);
    setRechazo(null);
    anotar({ tipo: 'ya_no_esta', nombre: confirmando.nombre });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `seFue` es el suceso
  }, [seFue]);

  const anotar = (r: ResultadoDeTomar) => setResultado((previo) => ({ n: (previo?.n ?? 0) + 1, r }));
  const resolver = (miembroId: string) => setResueltas((previas) => new Set(previas).add(miembroId));

  type Enviado = Omit<Intento, 'situacion'>;
  function contestado(i: Enviado, r: ResultadoCuenta) {
    setIntento(null);
    // Entre tanto puede estarse confirmando otra: ésa no se cierra.
    const cerrarLaSuya = () => setConfirmando((c) => (c?.cuenta.miembro_id === i.miembroId ? null : c));
    if (r.ok) {
      resolver(i.miembroId);
      cerrarLaSuya();
      anotar({ tipo: 'tomada', nombre: i.nombre });
      void releer();
    } else if (r.motivo === 'total_cambiado') {
      // Con la confirmación delante se enseña ahí; si ya se había ido de ella, se avisa y la tarjeta trae el total nuevo.
      if (confirmando?.cuenta.miembro_id === i.miembroId) setRechazo({ miembroId: i.miembroId, totalCentavos: r.totalCentavos, visto: estado });
      else anotar({ tipo: 'cambio', nombre: i.nombre });
      void releer();
    } else if (r.motivo === 'ya_tomada') {
      resolver(i.miembroId);
      cerrarLaSuya();
      anotar({ tipo: 'la_paga', nombre: i.nombre, paga: i.nombres.get(r.laPaga.miembroId) ?? r.laPaga.alias });
      void releer();
    } else if (r.motivo === 'no_esta') {
      resolver(i.miembroId);
      cerrarLaSuya();
      anotar({ tipo: 'ya_no_esta', nombre: i.nombre });
      void releer();
    } else if (r.motivo === 'pago_validado' || r.motivo === 'rango') {
      setConfirmando(null);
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
        // Otra acción de la cuenta iba en camino: ésta no salió, y de la de antes se sigue sin saber.
        return !respuesta.ok && respuesta.motivo === 'ocupado' ? { ok: false, motivo: 'sin_respuesta', reintentarEn: null } : respuesta;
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
    const i: Enviado = { miembroId: confirmando.cuenta.miembro_id, nombre: confirmando.nombre, totalCentavos, nombres: confirmando.nombres };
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

  /** «Comprobar ahora» e «Intentar otra vez»: el mismo pago, con el mismo total que se vio. */
  function comprobar() {
    if (!intento || enviando) return;
    setIntento({ ...intento, situacion: 'en_duda' });
    setRepeticion((previa) => ({ n: (previa?.n ?? 0) + 1, desde: Date.now(), alInstante: true, pedidaS: null }));
  }

  const sinVer = rechazo !== null && rechazo.miembroId === confirmando?.cuenta.miembro_id && rechazo.visto === estado;

  return {
    cuentas,
    nombres,
    miNombre: estado ? miNombreRepetido(estado, cuentas) : null,
    confirmando,
    /** El total de la confirmación y si todavía falta el detalle que lo acompaña. */
    total: confirmando ? (sinVer ? rechazo.totalCentavos : confirmando.cuenta.total_centavos) : 0,
    sinVer,
    intento,
    enviando,
    resultado,
    elegir(miembroId: string) {
      const cuenta = cuentas.find((c) => c.miembro_id === miembroId);
      if (!cuenta || intento || enviando) return; // de una en una
      setResultado(null);
      setRechazo(null);
      setConfirmando({ cuenta, nombre: nombres.get(miembroId) ?? cuenta.alias, totalInicial: cuenta.total_centavos, nombres });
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
    comprobar,
  };
}

export type ControladorTomar = ReturnType<typeof useTomarCuenta>;

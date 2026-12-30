import { useMemo, useState, type ReactNode } from 'react';

import { ErrorApi } from '../../compartido/http';
import { claseDeError } from '../entrada/errores';
import type { NoLoConozcoRespuesta, ServicioEntrada, SesionEstado } from '../entrada/servicio';
import estilos from './Llave.module.css';
import { PilaDeAvisos } from './PilaDeAvisos';

/** «Entró <alias>» sólo se dice de quien llegó hace poco; el reloj del teléfono puede ir algo desfasado, por eso el margen. */
export const VIGENCIA_AVISO_ENTRO_MS = 10 * 60 * 1000;

const MENSAJES: Record<NoLoConozcoRespuesta['resultado'], string> = {
  avisado: 'Avisamos a tu mesero y le preguntamos a la mesa.',
  ya_avisado: 'Ya avisamos a tu mesero y le preguntamos a la mesa.',
  retirado: 'Listo: ya no está en la mesa.',
  con_el_personal: 'Responde por algo que ya pidió: lo decide tu mesero.',
};

export interface PropsAvisosDeLaMesa {
  estado: SesionEstado | null;
  servicio: Pick<ServicioEntrada, 'noLoConozco'>;
  ahora?: () => number;
  /** 403 `FUERA_DE_LA_MESA` de la acción: el personal ya no lo tiene en la mesa (T-3.15: un 403 o un 410 de una acción encienden el fin). */
  alSalirDeLaMesa?: () => void;
  /** 410 de la acción: la mesa se cerró. */
  alCerrarse?: () => void;
  /** Esperan sin enseñarse y salen después: en «Mi cuenta» taparían lo que hay que leer antes de pagar o el total que ve el mesero. */
  enEspera?: boolean;
  /** Otra tarjeta para la misma pila, después de las suyas: cada pila va fija arriba y dos se taparían. */
  children?: ReactNode;
}

/**
 * «Entró <alias>» con «No lo conozco» (AC-42.15) y la pregunta a los demás «<por> no conoce a <sobre>. ¿Lo sacamos?» (AC-42.16,
 * AC-42.17). Un solo comensal nunca saca a nadie: el primer toque avisa al mesero y pregunta a la mesa, y quien lo confirma
 * es el segundo. Los dos votos son sólo sobre quien entró a la mesa después que yo (AC-42.27, A16): «Entró» no sale de quien
 * llegó antes o a la vez, y la pregunta tampoco. Nada de esto se guarda: lo ya visto sólo vive mientras la página está abierta.
 */
export function AvisosDeLaMesa({ estado, servicio, ahora = Date.now, alSalirDeLaMesa, alCerrarse, enEspera = false, children }: PropsAvisosDeLaMesa) {
  const [vistos, setVistos] = useState<ReadonlySet<string>>(new Set());
  const [dichos, setDichos] = useState<ReadonlyMap<string, string>>(new Map());
  const [enCurso, setEnCurso] = useState<string | null>(null);

  const tarjetas = useMemo(() => {
    if (!estado) return [];
    const alias = (id: string) => estado.miembros.find((m) => m.id === id)?.alias ?? null;
    const llegada = (m: { unido_en?: string | null } | undefined) => (m?.unido_en ? Date.parse(m.unido_en) : NaN);
    const miLlegada = llegada(estado.miembros.find((m) => m.id === estado.yo));
    /** AC-42.27 (A16): sólo se duda de quien entró a la mesa después que yo; de quien llegó antes o a la vez, no (el servidor responde 409 `ENTRO_ANTES_QUE_TU`). Sin las dos llegadas no se ofrece nada. */
    const llegoDespuesQueYo = (m: { unido_en?: string | null } | undefined) => {
      const llego = llegada(m);
      return !Number.isNaN(miLlegada) && !Number.isNaN(llego) && llego > miLlegada;
    };
    const lista: { clave: string; sobre: string; texto: string; pregunta: boolean; avise: boolean }[] = [];
    for (const d of estado.dudas ?? []) {
      const sobre = alias(d.sobre_miembro_id);
      const por = alias(d.por_miembro_id);
      if (!sobre || !por || d.sobre_miembro_id === estado.yo) continue;
      const clave = `duda:${d.sobre_miembro_id}:${d.por_miembro_id}`;
      if (d.por_miembro_id === estado.yo) lista.push({ clave, sobre: d.sobre_miembro_id, texto: `Avisaste que no conoces a ${sobre}. Esperamos a que otra persona de la mesa lo confirme.`, pregunta: false, avise: true });
      // «¿Lo sacamos?» sólo a quien ya estaba cuando entró esa persona: confirmar también es un voto (AC-42.27).
      else if (llegoDespuesQueYo(estado.miembros.find((m) => m.id === d.sobre_miembro_id))) lista.push({ clave, sobre: d.sobre_miembro_id, texto: `${por} no conoce a ${sobre}. ¿Lo sacamos?`, pregunta: true, avise: false });
    }
    const conDuda = new Set((estado.dudas ?? []).map((d) => d.sobre_miembro_id));
    for (const m of estado.miembros) {
      if (m.id === estado.yo || conDuda.has(m.id) || !llegoDespuesQueYo(m)) continue;
      if (ahora() - llegada(m) > VIGENCIA_AVISO_ENTRO_MS) continue;
      lista.push({ clave: `entro:${m.id}`, sobre: m.id, texto: `Entró ${m.alias}`, pregunta: false, avise: false });
    }
    return lista;
  }, [estado, ahora]);

  const decir = async (clave: string, sobre: string) => {
    if (enCurso) return;
    setEnCurso(clave);
    let texto: string;
    try {
      texto = MENSAJES[(await servicio.noLoConozco(sobre)).resultado];
    } catch (error) {
      const clase = claseDeError(error);
      // Una mesa que ya no es suya no es un «no pudimos avisar»: pasa a su pantalla (la acción ya no sale).
      if (clase === 'cerrada' || clase === 'fuera_de_la_mesa') {
        (clase === 'cerrada' ? alCerrarse : alSalirDeLaMesa)?.();
        return;
      }
      if (clase === 'mesa_cambiada') return; // lo dice y lo resuelve la entrada (AC-34.7)
      texto =
        error instanceof ErrorApi && error.estado === 404
          ? 'Ya no está en la mesa.'
          : clase === 'entro_antes_que_tu'
            ? 'Sólo puedes decirlo de quien entró a la mesa después que tú.'
            : clase === 'sin_conexion'
              ? 'Sin conexión. Inténtalo de nuevo.'
              : clase === 'limite'
                ? 'Vamos un poco rápido. Espera unos segundos.'
                : 'No pudimos avisar. Inténtalo de nuevo.';
    } finally {
      setEnCurso(null);
    }
    setDichos((d) => new Map(d).set(clave, texto));
  };
  const cerrar = (clave: string) => setVistos((v) => new Set(v).add(clave));

  const visibles = tarjetas.filter((t) => !vistos.has(t.clave));
  if (enEspera || (visibles.length === 0 && !children)) return null;
  return (
    <PilaDeAvisos role="region" aria-label="Avisos de la mesa">
      {visibles.map((t) => {
        const dicho = dichos.get(t.clave);
        const esEntro = t.clave.startsWith('entro:');
        return (
          <div key={t.clave} className={estilos.tarjeta} role="status">
            <p className={estilos.tarjetaTexto}>{dicho ?? t.texto}</p>
            <div className={estilos.acciones}>
              {!dicho && esEntro && (
                <button type="button" className={estilos.accion} disabled={enCurso !== null} onClick={() => void decir(t.clave, t.sobre)}>
                  No lo conozco
                </button>
              )}
              {!dicho && t.pregunta && (
                <button type="button" className={estilos.accionVino} disabled={enCurso !== null} onClick={() => void decir(t.clave, t.sobre)}>
                  Sí, sacarlo
                </button>
              )}
              <button type="button" className={estilos.accion} onClick={() => cerrar(t.clave)}>
                {t.pregunta && !dicho ? 'No' : esEntro && !dicho ? 'Está bien' : 'Entendido'}
              </button>
            </div>
          </div>
        );
      })}
      {children}
    </PilaDeAvisos>
  );
}

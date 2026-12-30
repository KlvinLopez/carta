import { useEffect, useState, type ReactNode, type Ref } from 'react';

import { Avatar, Boton } from '../../compartido/componentes';
import { PilaDeAvisos } from '../llave/PilaDeAvisos';
import estilos from './Cuenta.module.css';
import propios from './CuentasEnLaMesa.module.css';
import { pesosDeCentavos } from './formato';
import type { ControladorTomar, CuentaQueQuedo, ResultadoDeTomar } from './useTomarCuenta';

/**
 * Cuánto tarda en pagar el botón desde que aparece o cambia de importe (AC-31.14, la regla de T-4.31): el segundo toque de un
 * doble toque pagaría un total que nadie leyó. [supuesto] 600 ms, como `ESPERA_TOTAL_NUEVO_MS` de la app del personal.
 */
export const ESPERA_ANTES_DE_PAGAR_MS = 600;

/** `true` al montarse y desde el mismo render en que `clave` cambia, durante `ms`; `alargar` vuelve a contar desde cero. */
function useRecienPintado(clave: string, ms: number): { reciente: boolean; alargar: () => void } {
  const [previa, setPrevia] = useState(clave);
  const [reciente, setReciente] = useState(true);
  const [toques, setToques] = useState(0);
  if (previa !== clave) {
    setPrevia(clave);
    setReciente(true);
  }
  useEffect(() => {
    if (!reciente) return;
    const t = setTimeout(() => setReciente(false), ms);
    return () => clearTimeout(t);
  }, [reciente, clave, toques, ms]);
  return { reciente, alargar: () => setToques((n) => n + 1) };
}

/** Lo que se dice al terminar (nunca «no se hizo» de algo que no se sabe). */
export function textoDeResultado(r: ResultadoDeTomar, miCuentaCerrada: boolean, quedanOtras: boolean): string {
  switch (r.tipo) {
    case 'tomada':
      if (miCuentaCerrada) return `Listo: la cuenta de ${r.nombre} ya está en la tuya, que sigue cerrada.`;
      return `Listo: la cuenta de ${r.nombre} ya está en la tuya. ${quedanOtras ? 'Queda otra cuenta en la mesa.' : 'Ya puedes cerrar la tuya.'}`;
    case 'la_paga':
      return `${r.paga} ya paga la de ${r.nombre}.`;
    case 'ya_no_esta':
      return `La cuenta de ${r.nombre} ya no está en la mesa.`;
    case 'cambio':
      return `El total de la cuenta de ${r.nombre} cambió. Revísalo antes de pagarla.`;
    case 'dejado':
      return 'Dejamos de intentarlo. Si ya había pasado a tu cuenta, la verás ahí.';
    case 'pago_validado':
      return 'Tu pago ya se validó: esa cuenta la puede pagar otra persona de la mesa o la resuelve el mesero.';
    case 'rango':
      return 'Con esa cuenta, tu total pasaría del máximo permitido. Llama a tu mesero.';
    case 'limite':
      return 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.';
    case 'generico':
      return 'No pudimos completar la acción. Inténtalo de nuevo.';
  }
}

/**
 * Lo que cambia de sitio lo demás al aparecer o irse: las cuentas que quedaron, la confirmación, la respuesta que falta y lo que
 * se dice de ellas. Al pagar la de Ana, donde estaba ese botón puede quedar «Cerrar mi cuenta».
 */
export const loQueQuedo = ({ cuentas, confirmando, intento, resultado, pasadas }: ControladorTomar) =>
  JSON.stringify([cuentas.map((c) => c.miembro_id), confirmando?.cuenta.miembro_id ?? null, intento !== null, resultado?.n ?? null, pasadas.length]);

/** Lo que se le dice a quien dejó de intentarlo y sí pasó: no es un «Listo», porque ya había dicho que no. */
const frasesDePasadas = (tomar: ControladorTomar) =>
  tomar.pasadas.map((p) => ({ id: p.miembroId, texto: `La cuenta de ${p.nombre} sí pasó a la tuya. Si no la vas a pagar, avísale a tu mesero.` }));

/** Dentro de «Mi mesa» o de «Mi cuenta». Se queda hasta «Entendido»: ningún otro resultado lo borra sin que se haya visto. */
export function AvisoYaPaso({ tomar, refAviso }: { tomar: ControladorTomar; refAviso: Ref<HTMLDivElement> }) {
  if (tomar.pasadas.length === 0) return null;
  return (
    <div className={estilos.seccion}>
      <div ref={refAviso} tabIndex={-1} role="status" className={estilos.seccion}>
        {frasesDePasadas(tomar).map((f) => (
          <p key={f.id} className={estilos.aviso}>
            {f.texto}
          </p>
        ))}
      </div>
      <Boton
        ancho
        variante="fantasma"
        onClick={(e) => {
          e.currentTarget.closest<HTMLElement>('[role="dialog"], [data-pagina]')?.focus(); // el botón se va: el foco no queda en el aire
          tomar.entendido();
        }}
      >
        Entendido
      </Boton>
    </div>
  );
}

/** Lo mismo con el menú o un platillo a la vista, encima de él. */
export function AvisoYaPasoEnElMenu({ tomar }: { tomar: ControladorTomar }) {
  if (tomar.pasadas.length === 0) return null;
  return (
    <PilaDeAvisos>
      <div className={propios.tarjeta} role="status">
        {frasesDePasadas(tomar).map((f) => (
          <p key={f.id} className={propios.tarjetaTexto}>
            {f.texto}
          </p>
        ))}
        <div className={propios.acciones}>
          <button type="button" className={propios.accion} onClick={tomar.entendido}>
            Entendido
          </button>
        </div>
      </div>
    </PilaDeAvisos>
  );
}

function Platillos({ cuenta, nombre }: { cuenta: CuentaQueQuedo; nombre: string }) {
  return (
    <ul className={estilos.partidas} aria-label={`Platillos de ${nombre}`}>
      {cuenta.platillos.map((p, i) => (
        <li key={`${p.platillo_id}-${i}`} className={estilos.fila}>
          <span>
            {p.cantidad} × {p.nombre}
          </span>
          <span className={estilos.importe}>{pesosDeCentavos(p.importe_centavos)}</span>
        </li>
      ))}
    </ul>
  );
}

function Quien({ cuenta, nombre }: { cuenta: CuentaQueQuedo; nombre: string }) {
  // El nombre ya va escrito al lado: el círculo es sólo su color.
  return (
    <span aria-hidden="true">
      <Avatar nombre={nombre} color={cuenta.color_avatar} />
    </span>
  );
}

/** La respuesta que no llegó: se dice que se sigue intentando pagar, y cómo pararlo (la repetición no es sólo mirar). */
function SinRespuesta({ tomar, nombre, situacion }: { tomar: ControladorTomar; nombre: string; situacion: 'en_duda' | 'sin_saber' }) {
  return (
    <div className={estilos.seccion}>
      <p className={estilos.aviso} role="status">
        {situacion === 'en_duda'
          ? `No nos llegó la respuesta. Seguimos intentando que la cuenta de ${nombre} pase a la tuya.`
          : `No nos llegó la respuesta y ya no lo intentamos solos. No sabemos si la cuenta de ${nombre} pasó a la tuya. Puedes intentarlo otra vez: no se suma dos veces.`}
      </p>
      <Boton ancho variante="secundario" cargando={tomar.enviando || tomar.ocupado} conservarFoco onClick={tomar.intentarAhora}>
        Intentar ahora
      </Boton>
      <Boton ancho variante="fantasma" onClick={tomar.dejar}>
        Ya no quiero pagarla
      </Boton>
    </div>
  );
}

interface PropsCuentas {
  tomar: ControladorTomar;
  /** Con mi pago validado ya no puedo tomar ninguna (409 `PAGO_YA_VALIDADO`): no se ofrece. */
  pagado: boolean;
  onElegir: (miembroId: string) => void;
  llamarMesero: ReactNode;
  /** El primer encabezado, para llevarle el foco cuando desaparece el botón que lo tenía. */
  refTitulo?: Ref<HTMLHeadingElement>;
}

/** Las cuentas que quedaron en la mesa y sus dos salidas (AC-31.13): pagarla o llamar al mesero. */
export function CuentasEnLaMesa({ tomar, pagado, onElegir, llamarMesero, refTitulo }: PropsCuentas) {
  const { cuentas, nombres, miNombre, intento, enviando } = tomar;
  const varias = cuentas.length > 1;
  return (
    <section aria-label="Cuentas que quedaron en la mesa" className={propios.enMesa}>
      {cuentas.map((c, i) => {
        const nombre = nombres.get(c.miembro_id) ?? c.alias;
        return (
          <article key={c.miembro_id} className={propios.cuentaDejada}>
            <div className={propios.quien}>
              <Quien cuenta={c} nombre={nombre} />
              <h2 ref={i === 0 ? refTitulo : undefined} tabIndex={-1} className={`${estilos.subtitulo} ${propios.nombre}`}>
                La cuenta de {nombre} quedó en la mesa: {pesosDeCentavos(c.total_centavos)}
              </h2>
            </div>
            <Platillos cuenta={c} nombre={nombre} />
            {!pagado && !intento && (
              <Boton ancho className={propios.botonLargo} cargando={enviando} conservarFoco onClick={() => onElegir(c.miembro_id)}>
                Yo pago la de {nombre}
              </Boton>
            )}
          </article>
        );
      })}
      {intento && <SinRespuesta tomar={tomar} nombre={intento.nombre} situacion={intento.situacion} />}
      {cuentas.length > 0 && (
        <p className={estilos.nota}>
          {miNombre && `Tú eres ${miNombre}. `}
          {varias ? 'Alguien tiene que pagarlas para que cierren las demás cuentas.' : 'Alguien tiene que pagarla para que cierren las demás.'}{' '}
          {pagado
            ? varias
              ? 'Tu pago ya se validó: las puede pagar otra persona de la mesa o las resuelve el mesero.'
              : 'Tu pago ya se validó: la puede pagar otra persona de la mesa o la resuelve el mesero.'
            : varias
              ? 'Si nadie las va a pagar, llama al mesero.'
              : 'Si nadie la va a pagar, llama al mesero.'}
        </p>
      )}
      {llamarMesero}
    </section>
  );
}

interface PropsConfirmar {
  tomar: ControladorTomar;
  /** Lo que se dice de mi cuenta si ya está cerrada («Marisol cerró tu cuenta.»); `null` si sigo pidiendo. */
  miCierre: string | null;
  /** Mi pago ya se validó, quizá con esta confirmación abierta: ya no hay botón (409 `PAGO_YA_VALIDADO`). */
  pagado: boolean;
  sinPedir: boolean;
  llamarMesero: ReactNode;
  refTitulo: Ref<HTMLHeadingElement>;
}

/** Los platillos y el total antes de pagar la de otra persona (AC-31.14). */
export function ConfirmarCuentaEnLaMesa({ tomar, miCierre, pagado, sinPedir, llamarMesero, refTitulo }: PropsConfirmar) {
  const { confirmando, total, sinVer, intento, enviando, ocupado, miNombre, resultado } = tomar;
  // El aviso de lo que sí pasó mueve el botón al aparecer o irse: también entonces se vuelve a contar.
  const { reciente, alargar } = useRecienPintado(`${total}:${sinVer}:${tomar.pasadas.length}`, ESPERA_ANTES_DE_PAGAR_MS);
  if (!confirmando) return null;
  const { cuenta, nombre, totalInicial } = confirmando;
  const enPausa = reciente || sinVer;
  const alTocar = () => {
    if (sinVer) return;
    if (reciente) alargar();
    else void tomar.pagar(total);
  };
  const fallo = resultado && (resultado.r.tipo === 'limite' || resultado.r.tipo === 'generico') ? textoDeResultado(resultado.r, false, false) : null;
  return (
    <section aria-label={`Pagar la cuenta de ${nombre}`} className={estilos.hoja}>
      <div className={propios.quien}>
        <Quien cuenta={cuenta} nombre={nombre} />
        <h2 ref={refTitulo} tabIndex={-1} className={`${estilos.subtitulo} ${propios.nombre}`}>
          ¿Pagas tú la cuenta de {nombre}?
        </h2>
      </div>
      {miNombre && <p className={estilos.nota}>Tú eres {miNombre}.</p>}
      {miCierre && !pagado && (
        <p className={estilos.estado} role="status">
          {miCierre} Si pagas la de {nombre}, la tuya sigue cerrada con el total nuevo.
        </p>
      )}
      {sinPedir && <p className={estilos.aviso}>Lo que no habías confirmado no se pidió.</p>}
      {sinVer ? <p className={estilos.estado}>Actualizando el detalle…</p> : <Platillos cuenta={cuenta} nombre={nombre} />}
      <p className={`${estilos.fila} ${estilos.granTotal}`}>
        <span>Total</span>
        <span data-testid="total-en-la-mesa">{pesosDeCentavos(total)}</span>
      </p>
      {!pagado && (
        <p className={estilos.nota}>
          Se suma completa a tu cuenta. {miCierre ? 'Tu propina queda como está; la puedes cambiar después.' : 'La propina la eliges al cerrar la tuya.'}
        </p>
      )}
      {total !== totalInicial && !intento && !pagado && (
        <p className={estilos.aviso} role="status">
          El total cambió: ahora son {pesosDeCentavos(total)}. Revísalo y toca otra vez.
        </p>
      )}
      {fallo && (
        <p className={estilos.aviso} role="alert">
          {fallo}
        </p>
      )}
      {intento ? (
        <SinRespuesta tomar={tomar} nombre={intento.nombre} situacion={intento.situacion} />
      ) : pagado ? (
        <p className={estilos.estado} role="status">
          Tu pago ya se validó: la puede pagar otra persona de la mesa o la resuelve el mesero.
        </p>
      ) : (
        <Boton ancho className={propios.botonLargo} cargando={enviando || ocupado} conservarFoco aria-disabled={enviando || ocupado || enPausa || undefined} onClick={alTocar}>
          {sinVer ? 'Actualizando el detalle…' : `Yo pago la de ${nombre} (${pesosDeCentavos(total)})`}
        </Boton>
      )}
      <Boton ancho variante="fantasma" onClick={tomar.volver}>
        Volver
      </Boton>
      {llamarMesero && (
        <>
          <p className={estilos.nota}>Si nadie la va a pagar, llama al mesero.</p>
          {llamarMesero}
        </>
      )}
    </section>
  );
}

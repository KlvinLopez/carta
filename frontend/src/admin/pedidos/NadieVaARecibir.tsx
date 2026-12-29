// El aviso fijo de Pedidos (AC-45.18): sin un teléfono suyo que reciba ni un correo comprobado al que se pueda escribir,
// al dueño no le llega una comanda olvidada. Si además ningún aparato del personal puede recibir, no le llega a nadie
// (T-4.71, B31). Sólo lo ve el dueño, que es quien puede arreglarlo.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import type { ServicioAvisos } from '../../avisos/servicio';
import { clasesBoton } from '../../compartido/componentes/Boton';
import { useSinMoverLoDeAbajo } from '../../compartido/useSinMoverLoDeAbajo';
import type { ServicioAjustes } from '../ajustes/servicio';
import { conPlazo } from '../gestion/plazo';
import estilos from './Pedidos.module.css';

export const NADIE_VA_A_RECIBIR = 'Nadie va a recibir avisos de este restaurante.';
export const SOLO_EL_PERSONAL = 'Como dueño no te llegan avisos: de una comanda olvidada sólo se avisa al personal en turno.';

interface Props {
  rid: string;
  ajustes: Pick<ServicioAjustes, 'correo'>;
  avisos: Pick<ServicioAvisos, 'misTelefonos'>;
  /** Si Carta le mandaría ahora el aviso a algún aparato del personal (`personal_recibe`); `null` mientras no se sepa. */
  personalRecibe: boolean | null;
}

/** Si al dueño no le llegaría nada. `null`: no se sabe; sin poder preguntar no se cambia lo que se decía. */
async function sinElSuyo({ rid, ajustes, avisos }: Omit<Props, 'personalRecibe'>, signal: AbortSignal): Promise<boolean | null> {
  try {
    const correo = await conPlazo((s) => ajustes.correo(rid, s), signal);
    if (!correo.puede_cambiarlo) return false;
    if (correo.puede_mandar && (correo.estado === 'comprobado' || correo.estado === 'de_la_cuenta')) return false;
    const mios = await conPlazo((s) => avisos.misTelefonos(s), signal);
    // Sin llave no hay teléfono que reciba, aunque siga en la lista como conectado.
    return !mios.llave_publica || !mios.telefonos.some((t) => t.estado === 'conectado');
  } catch {
    return null;
  }
}

export function NadieVaARecibir({ rid, ajustes, avisos, personalRecibe }: Props) {
  const [mostrar, setMostrar] = useState(false);
  useEffect(() => {
    const control = new AbortController();
    setMostrar(false);
    const mirar = () =>
      void sinElSuyo({ rid, ajustes, avisos }, control.signal).then((r) => {
        if (!control.signal.aborted && r !== null) setMostrar(r);
      });
    mirar();
    const alVolver = () => {
      if (document.visibilityState === 'visible') mirar();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      control.abort();
      document.removeEventListener('visibilitychange', alVolver);
    };
  }, [rid, ajustes, avisos]);

  if (!mostrar || personalRecibe === null) return null;
  return <Aviso texto={personalRecibe ? SOLO_EL_PERSONAL : NADIE_VA_A_RECIBIR} />;
}

function Aviso({ texto }: { texto: string }) {
  // Cambia solo, cuando alguien del personal entra o sale, y puede ocupar otro renglón: el toque que iba a una mesa no cae en
  // otra. Al llegar no frena nada: abrir Pedidos no puede costarle un toque a quien va a atender (AC-49.19).
  const caja = useRef<HTMLDivElement>(null);
  useSinMoverLoDeAbajo(caja, texto);
  return (
    <div ref={caja} className={estilos.aviso} role="status">
      <p>{texto}</p>
      <Link to="/admin/ajustes#avisos" className={clasesBoton({ variante: 'secundario', compacto: true })}>
        Ir a Ajustes
      </Link>
    </div>
  );
}

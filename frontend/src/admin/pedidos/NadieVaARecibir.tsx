// El aviso fijo de Pedidos (AC-45.18): sin un teléfono que reciba ni un correo comprobado al que se pueda escribir, una
// comanda olvidada no le llega a nadie. Sólo lo ve el dueño, que es quien puede arreglarlo.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import type { ServicioAvisos } from '../../avisos/servicio';
import { clasesBoton } from '../../compartido/componentes/Boton';
import { ErrorApi } from '../../compartido/http';
import type { ServicioAjustes } from '../ajustes/servicio';
import { conPlazo } from '../gestion/plazo';
import estilos from './Pedidos.module.css';

export const NADIE_VA_A_RECIBIR = 'Nadie va a recibir avisos de este restaurante.';

interface Props {
  rid: string;
  ajustes: Pick<ServicioAjustes, 'correo'>;
  avisos: Pick<ServicioAvisos, 'misTelefonos'>;
}

/** `null`: no se sabe, o alguien sí va a recibir. Sin poder preguntar no se cambia lo que se decía. */
async function nadie({ rid, ajustes, avisos }: Props, signal: AbortSignal): Promise<boolean | null> {
  try {
    const correo = await conPlazo((s) => ajustes.correo(rid, s), signal);
    if (!correo.puede_cambiarlo) return false;
    if (correo.puede_mandar && (correo.estado === 'comprobado' || correo.estado === 'de_la_cuenta')) return false;
    const mios = await conPlazo((s) => avisos.misTelefonos(s), signal).catch((fallo: unknown) => {
      // Sin llave no hay teléfono que reciba.
      if (fallo instanceof ErrorApi && fallo.codigo === 'AVISOS_NO_DISPONIBLES') return { llave_publica: '', telefonos: [] };
      throw fallo;
    });
    return !mios.llave_publica || !mios.telefonos.some((t) => t.estado === 'conectado');
  } catch {
    return null;
  }
}

export function NadieVaARecibir({ rid, ajustes, avisos }: Props) {
  const [mostrar, setMostrar] = useState(false);
  useEffect(() => {
    const control = new AbortController();
    setMostrar(false);
    const mirar = () =>
      void nadie({ rid, ajustes, avisos }, control.signal).then((r) => {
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

  if (!mostrar) return null;
  return (
    <div className={estilos.aviso} role="status">
      <p>{NADIE_VA_A_RECIBIR}</p>
      <Link to="/admin/ajustes#avisos" className={clasesBoton({ variante: 'secundario', compacto: true })}>
        Ir a Ajustes
      </Link>
    </div>
  );
}

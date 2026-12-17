import { useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import estilos from '../entrada/Entrada.module.css';
import type { SolicitudEstado } from '../entrada/servicio';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';

export interface PropsPantallaSolicitud {
  solicitud: SolicitudEstado;
  /** La última pregunta al servidor falló: se avisa sin tapar la espera. */
  aviso?: 'red' | 'servidor' | null;
  onVerMenu: () => void;
  /** «Pedir de nuevo»: vuelve a la pantalla del nombre. */
  onPedirDeNuevo: () => void;
  /** «Entrar» tras «La mesa ya está libre» (AC-33.11): `entrar` con el código que el teléfono ya tiene. */
  onEntrar: () => void;
}

/** El personal cerró la sesión para la que se pidió («Liberar» o «Mesa limpia»): la mesa quedó libre. */
export function mesaLiberada(solicitud: SolicitudEstado): boolean {
  return solicitud.estado === 'vencida' && solicitud.cierre === 'mesa_liberada';
}

/**
 * La espera de quien pidió entrar a una mesa (F3-4): esperando, «no pudimos agregarte», vencida o «la mesa ya está libre»
 * (AC-33.11, con «Entrar»); el menú sigue a la vista.
 */
export function PantallaSolicitud({ solicitud, aviso = null, onVerMenu, onPedirDeNuevo, onEntrar }: PropsPantallaSolicitud) {
  const titulo = useFocoEnTitulo();
  // Una sola acción en vuelo: el segundo toque antes de que la pantalla cambie no sale.
  const enVuelo = useRef(false);
  const [ocupado, setOcupado] = useState(false);
  const { estado, restaurante_nombre: restaurante, mesa_numero: mesa } = solicitud;
  const libre = mesaLiberada(solicitud);
  const copia = libre
    ? { simbolo: '✓', titulo: 'La mesa ya está libre', texto: `El personal de ${restaurante} liberó la mesa ${mesa}. Toca «Entrar» para sentarte; no tienes que esperar a nadie.` }
    : estado === 'rechazada'
      ? { simbolo: '!', titulo: 'No pudimos agregarte', texto: `El personal de ${restaurante} no pudo sumarte a la mesa ${mesa}. Habla con tu mesero y te ayuda a sentarte.` }
      : estado === 'vencida'
        ? { simbolo: '⏳', titulo: 'Tu solicitud venció', texto: 'Nadie la atendió a tiempo. Puedes pedirla de nuevo.' }
        : { simbolo: '…', titulo: 'Esperando a tu mesero', texto: `Le avisamos a ${restaurante} que quieres entrar a la mesa ${mesa}. En cuanto te acepten, entras solo; mientras tanto puedes ver el menú.` };
  const aviso_ =
    aviso === 'red' ? 'Sin conexión. Seguimos intentando.' : aviso === 'servidor' ? 'No pudimos revisar tu solicitud. Seguimos intentando.' : null;
  const una = (accion: () => void) => () => {
    if (enVuelo.current) return;
    enVuelo.current = true;
    setOcupado(true);
    accion();
  };
  const conAccion = estado === 'vencida';
  return (
    <Pantalla>
      <div className={e.centrado}>
        <div className={e.ilustracion} aria-hidden="true">
          {copia.simbolo}
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          {copia.titulo}
        </h1>
        <p className={e.texto} role="status">
          {copia.texto}
        </p>
        {aviso_ && (
          <p className={estilos.error} role="status">
            {aviso_}
          </p>
        )}
        {libre && (
          <Boton onClick={una(onEntrar)} disabled={ocupado}>
            Entrar
          </Boton>
        )}
        {conAccion && !libre && (
          <Boton onClick={una(onPedirDeNuevo)} disabled={ocupado}>
            Pedir de nuevo
          </Boton>
        )}
        <Boton variante={conAccion ? 'secundario' : 'primario'} onClick={onVerMenu}>
          Ver el menú
        </Boton>
      </div>
    </Pantalla>
  );
}

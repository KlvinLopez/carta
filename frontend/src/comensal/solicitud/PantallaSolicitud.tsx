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
}

/** La espera de quien pidió entrar a una mesa (F3-4): esperando, «no pudimos agregarte» o vencida; el menú sigue a la vista. */
export function PantallaSolicitud({ solicitud, aviso = null, onVerMenu, onPedirDeNuevo }: PropsPantallaSolicitud) {
  const titulo = useFocoEnTitulo();
  const { estado, restaurante_nombre: restaurante, mesa_numero: mesa } = solicitud;
  const copia =
    estado === 'rechazada'
      ? { simbolo: '!', titulo: 'No pudimos agregarte', texto: `El personal de ${restaurante} no pudo sumarte a la mesa ${mesa}. Habla con tu mesero y te ayuda a sentarte.` }
      : estado === 'vencida'
        ? { simbolo: '⏳', titulo: 'Tu solicitud venció', texto: 'Nadie la atendió a tiempo. Puedes pedirla de nuevo.' }
        : { simbolo: '…', titulo: 'Esperando a tu mesero', texto: `Le avisamos a ${restaurante} que quieres entrar a la mesa ${mesa}. En cuanto te acepten, entras solo; mientras tanto puedes ver el menú.` };
  const aviso_ =
    aviso === 'red' ? 'Sin conexión. Seguimos intentando.' : aviso === 'servidor' ? 'No pudimos revisar tu solicitud. Seguimos intentando.' : null;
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
        {estado === 'vencida' && <Boton onClick={onPedirDeNuevo}>Pedir de nuevo</Boton>}
        <Boton variante={estado === 'vencida' ? 'secundario' : 'primario'} onClick={onVerMenu}>
          Ver el menú
        </Boton>
      </div>
    </Pantalla>
  );
}

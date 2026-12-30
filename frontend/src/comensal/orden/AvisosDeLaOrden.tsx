import type { Ref } from 'react';

import { Boton } from '../../compartido/componentes';
import estilos from './Orden.module.css';
import { textoDeAviso, textoDeNotasPerdidas } from './textos';
import type { ControladorOrden } from './useOrden';

/** Lo que no se pudo o no se sabe si quedó, y la última nota que no se guardó, hasta «Entendido». */
export function AvisosDeLaOrden({ controlador, refAviso }: { controlador: ControladorOrden; refAviso: Ref<HTMLParagraphElement> }) {
  const { aviso, notasPerdidas } = controlador;
  return (
    <>
      {aviso && (
        <p ref={refAviso} className={estilos.aviso} role="alert" data-tipo={aviso.tipo}>
          {textoDeAviso(aviso)}
        </p>
      )}
      {notasPerdidas.length > 0 && (
        <div className={`${estilos.aviso} ${estilos.avisoPerdidas}`} role="alert">
          <p>{textoDeNotasPerdidas(notasPerdidas)}</p>
          <Boton variante="secundario" onClick={controlador.olvidarNotasPerdidas}>
            Entendido
          </Boton>
        </div>
      )}
    </>
  );
}

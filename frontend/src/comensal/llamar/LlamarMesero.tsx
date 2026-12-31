import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { enMinutos } from '../orden/espera';
import { Reloj } from '../orden/Reloj';
import { textoDeFalloDeLlamada } from '../orden/textos';
import type { ControladorOrden } from '../orden/useOrden';
import estilos from './Llamar.module.css';

/** «Llamar al mesero», con su enfriamiento, en la hoja de la campana y junto a una cuenta que quedó en la mesa (AC-12.3). */
export function LlamarMesero({ controlador }: { controlador: ControladorOrden }) {
  const espera = controlador.segundosDeLlamada;
  // Sólo el fallo de una llamada hecha desde aquí: la hoja se desmonta al cerrarse y no arrastra el de antes.
  const [pulsado, setPulsado] = useState(false);
  const fallo = pulsado && espera === 0 ? controlador.falloDeLlamada : null;
  return (
    <section aria-label="Llamar al mesero" className={estilos.seccion}>
      {fallo && (
        <p className={estilos.fallo} role="alert">
          {textoDeFalloDeLlamada(fallo)}
        </p>
      )}
      <Boton
        ancho
        variante="secundario"
        className={estilos.llamada}
        disabled={espera > 0}
        onClick={() => {
          setPulsado(true);
          void controlador.llamarMesero();
        }}
      >
        {espera > 0 ? <OtraLlamadaEn segundos={espera} /> : 'Llamar al mesero'}
      </Boton>
    </section>
  );
}

/** «Mesero avisado · otra llamada en 2:56». La cifra cambia cada segundo y no se le lee a nadie así: el lector oye los minutos. */
export function OtraLlamadaEn({ segundos }: { segundos: number }) {
  return (
    <>
      <span className={estilos.anillo} aria-hidden="true" />
      <span aria-hidden="true">
        Mesero avisado · otra llamada en <Reloj segundos={segundos} />
      </span>
      <span className={estilos.soloLectores}>{`Mesero avisado. Otra llamada en ${enMinutos(segundos)}.`}</span>
    </>
  );
}

import { useId, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { enMinutos } from '../orden/espera';
import { Reloj } from '../orden/Reloj';
import { textoDeFalloDeLlamada } from '../orden/textos';
import type { ControladorOrden } from '../orden/useOrden';
import { Fila } from './Fila';
import estilos from './Llamar.module.css';

/**
 * «Llamar al mesero», con su enfriamiento (AC-12.3): un botón junto a una cuenta que quedó en la mesa o, con `fila`, el primer
 * renglón de la hoja de la campana.
 */
export function LlamarMesero({ controlador, fila = false }: { controlador: ControladorOrden; fila?: boolean }) {
  const espera = controlador.segundosDeLlamada;
  const idDetalle = useId();
  // Sólo el fallo de una llamada hecha desde aquí: la hoja se desmonta al cerrarse y no arrastra el de antes.
  const [pulsado, setPulsado] = useState(false);
  const fallo = pulsado && espera === 0 ? controlador.falloDeLlamada : null;
  const llamar = () => {
    setPulsado(true);
    void controlador.llamarMesero();
  };
  return (
    <section aria-label="Llamar al mesero" className={estilos.seccion}>
      {fallo && (
        <p className={estilos.fallo} role="alert">
          {textoDeFalloDeLlamada(fallo)}
        </p>
      )}
      {fila ? (
        <Fila dibujo="campana" principal={espera === 0} disabled={espera > 0} onClick={llamar} aria-describedby={espera > 0 ? undefined : idDetalle}>
          <span className={estilos.caras}>
            {espera > 0 ? (
              <>
                <span>
                  <span aria-hidden="true">
                    <span className={estilos.nombre}>Mesero avisado</span>
                    <span className={estilos.detalle} data-cuenta="">
                      Otra llamada en <Reloj segundos={espera} />
                    </span>
                  </span>
                  <span className={estilos.soloLectores}>{fraseDeLaEspera(espera)}</span>
                </span>
                {/* La cara de llamar sigue midiendo: el renglón mide lo mismo antes y después de avisar. */}
                <span className={estilos.medida} aria-hidden="true">
                  <span className={estilos.nombre} data-medida="Llamar al mesero" />
                  <span className={estilos.detalle} data-medida="Suena en el teléfono del personal" />
                </span>
              </>
            ) : (
              <span>
                <span className={estilos.nombre}>Llamar al mesero</span>
                <span className={estilos.detalle} id={idDetalle} aria-hidden="true">
                  Suena en el teléfono del personal
                </span>
              </span>
            )}
          </span>
        </Fila>
      ) : (
        <Boton ancho variante="secundario" className={estilos.llamada} disabled={espera > 0} onClick={llamar}>
          {espera > 0 ? <OtraLlamadaEn segundos={espera} /> : 'Llamar al mesero'}
        </Boton>
      )}
    </section>
  );
}

/** Lo que oye el lector de pantalla, con los minutos: una cifra que cambia cada segundo no se le lee a nadie. */
const fraseDeLaEspera = (segundos: number) => `Mesero avisado. Otra llamada en ${enMinutos(segundos)}.`;

/** «Mesero avisado · otra llamada en 2:56». La cifra cambia cada segundo y no se le lee a nadie así: el lector oye los minutos. */
export function OtraLlamadaEn({ segundos }: { segundos: number }) {
  return (
    <>
      <span className={estilos.anillo} aria-hidden="true" />
      <span aria-hidden="true" data-cuenta="">
        Mesero avisado · otra llamada en <Reloj segundos={segundos} />
      </span>
      <span className={estilos.soloLectores}>{fraseDeLaEspera(segundos)}</span>
    </>
  );
}

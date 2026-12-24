import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { guardarComoArchivo } from '../alta/descarga';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import type { Archivo } from './bajas';

/** «Descargar mi carta» (AC-44.23): el archivo sale con el token en la cabecera y el nombre que manda el servidor. */
export function BotonDescargarCarta({
  pedir,
  alNoExistir,
}: {
  pedir: (signal: AbortSignal) => Promise<Archivo>;
  /** Un 404: lo que se veía quizá ya no es verdad. */
  alNoExistir?: () => void;
}) {
  const [bajando, setBajando] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);

  async function descargar() {
    setBajando(true);
    setFallo(null);
    try {
      const { blob, nombre } = await conPlazo(pedir);
      guardarComoArchivo(blob, nombre ?? 'carta.csv');
    } catch (error) {
      setFallo(mensajeDe(error, 'No pudimos descargar tu carta. Inténtalo de nuevo.'));
      if (error instanceof ErrorApi && error.estado === 404) alNoExistir?.();
    }
    setBajando(false);
  }

  return (
    <>
      <Boton variante="secundario" ancho cargando={bajando} conservarFoco onClick={() => void descargar()}>
        Descargar mi carta
      </Boton>
      {fallo && (
        <p className={c.error} role="alert">
          {fallo}
        </p>
      )}
    </>
  );
}

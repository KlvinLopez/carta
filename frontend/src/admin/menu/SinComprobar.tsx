import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import c from './Menu.module.css';

/** No se sabe si quedó un cambio, y tampoco se pudo ver (T-4.82). Se quita solo en cuanto la lista está al día. */
export function SinComprobar({ texto, alReintentar }: { texto: string; alReintentar: () => Promise<unknown> }) {
  const [leyendo, setLeyendo] = useState(false);
  return (
    <div className={`${c.aviso} ${c.avisoConBoton}`} role="alert">
      <span>{texto}</span>
      <Boton
        variante="secundario"
        compacto
        cargando={leyendo}
        conservarFoco
        onClick={() => {
          setLeyendo(true);
          void alReintentar().finally(() => setLeyendo(false));
        }}
      >
        Reintentar
      </Boton>
    </div>
  );
}

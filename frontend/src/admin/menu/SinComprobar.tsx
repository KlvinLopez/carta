import { useState, type ReactNode } from 'react';

import { Boton } from '../../compartido/componentes';
import c from './Menu.module.css';
import type { Nota } from './useInterruptores';
import { useToquePegado } from './useToquePegado';

/** No se sabe si quedó un cambio, y tampoco se pudo ver (T-4.82). Se quita solo en cuanto la lista está al día. */
export function SinComprobar({ texto, de, alReintentar }: { texto: ReactNode; de?: string; alReintentar: () => Promise<unknown> }) {
  const [leyendo, setLeyendo] = useState(false);
  return (
    <div className={`${c.aviso} ${c.avisoConBoton}`} role="alert">
      <span>{texto}</span>
      <Boton
        variante="secundario"
        compacto
        cargando={leyendo}
        conservarFoco
        aria-label={de && `Reintentar: ${de}`}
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

/** Un aviso que ya dice todo lo que hay que saber: se cierra. */
export function AvisoCerrable({ texto, de, alCerrar }: { texto: ReactNode; de?: string; alCerrar: () => void }) {
  return (
    <div className={c.aviso} role="alert">
      <span>{texto}</span>
      <button type="button" className={c.cerrarAviso} onClick={alCerrar} aria-label={de ? `Cerrar aviso: ${de}` : 'Cerrar aviso'}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}

/**
 * Lo que dice de sus interruptores un platillo. Va en su fila: con una carta larga, arriba de la lista no se ve. `suelto`: su fila no está
 * a la vista (una búsqueda, su categoría cerrada, la otra lista), y sale arriba con su nombre. En la fila, el nombre es para el lector.
 */
export function AvisoDelPlatillo({
  nombre,
  nota,
  suelto = false,
  alReintentar,
  alCerrar,
}: {
  nombre: string;
  nota: Nota;
  suelto?: boolean;
  alReintentar: () => Promise<unknown>;
  alCerrar: () => void;
}) {
  // Con una nota de cada interruptor, al cerrar la primera sale la otra en el mismo lugar: el doble toque no la cierra sin leerla.
  const pegado = useToquePegado(nota.texto);
  const texto = (
    <>
      <span className={suelto ? undefined : c.srSolo}>{suelto ? `«${nombre}»: ` : `${nombre}: `}</span>
      {nota.texto}
    </>
  );
  return nota.sinLeer ? (
    <SinComprobar texto={texto} de={nombre} alReintentar={alReintentar} />
  ) : (
    <AvisoCerrable texto={texto} de={nombre} alCerrar={() => pegado() || alCerrar()} />
  );
}

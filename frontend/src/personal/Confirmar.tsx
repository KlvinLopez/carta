import type { ReactNode } from 'react';

import { Boton, HojaInferior, Rotulo } from '../compartido/componentes';
import estilos from './Personal.module.css';

interface Props {
  abierta: boolean;
  titulo: string;
  descripcion?: string;
  etiqueta: string;
  /** Aclaración de una línea antes de confirmar (por ejemplo, lo que pasa con una cuenta flotante). */
  children?: ReactNode;
  /** La acción está en camino y la hoja la espera abierta: el botón no responde, sin perder el foco. */
  cargando?: boolean;
  onConfirmar: () => void;
  onCerrar: () => void;
}

/** Confirmación en hoja inferior para lo que no se deshace de un toque (validar un pago, limpiar, liberar, quitar…). */
export function Confirmar({ abierta, titulo, descripcion, etiqueta, children, cargando = false, onConfirmar, onCerrar }: Props) {
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo={titulo} descripcion={descripcion}>
      <div className={estilos.hoja}>
        {children}
        <Boton ancho cargando={cargando} conservarFoco onClick={onConfirmar}>
          <Rotulo>{etiqueta}</Rotulo>
        </Boton>
        <Boton ancho variante="fantasma" onClick={onCerrar}>
          Ahora no
        </Boton>
      </div>
    </HojaInferior>
  );
}

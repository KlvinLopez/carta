import { useEffect, useRef, useState } from 'react';

import { Boton, HojaInferior } from '../../compartido/componentes';
import type { Analitica } from '../analitica/cola';
import type { ResultadoUnirse } from '../entrada/useEntrada';
import { AlUnirse, useAlUnirse } from '../textos/AlUnirse';
import { useEstadoTextos } from '../textos/textosDelComensal';
import { CasillasCifras } from './CasillasCifras';
import { CIFRAS_DE_LA_LLAVE } from './cifras';
import estilos from './Llave.module.css';

export const MENSAJES_UNIRSE: Record<Exclude<Extract<ResultadoUnirse, { ok: false }>['motivo'], 'ocupado'>, string> = {
  codigo_incorrecto: 'Ese código no es.',
  llave_vencida: 'Esa entrada ya no vale: pide otra.',
  llave_necesaria: 'Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa.',
  entrada_cerrada: 'La entrada a esta mesa está cerrada; tu mesero puede dar la entrada.',
  llena: 'Esta mesa ya está completa. Pide al mesero que te ayude a sumarte.',
  mesa_cerrando: 'Esta mesa está cerrando su cuenta; habla con tu mesero.',
  sin_conexion: 'Sin conexión. Revisa tu señal e inténtalo de nuevo.',
  limite: 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.',
  generico: 'No pudimos unirte a la mesa. Inténtalo de nuevo.',
};

export interface PropsHojaUnirme {
  abierta: boolean;
  onCerrar: () => void;
  numeroMesa: number | null;
  /** Lo que ya se sabe al abrir (la variante cómoda ya no admitió sin llave): se explica sin borrar nada. */
  aviso?: string | null;
  /** La entrada sin código (variante cómoda) con los textos publicados: la misma hoja, sin casillas (AC-49.8). */
  sinCifras?: boolean;
  onUnirse: (cifras: string) => Promise<ResultadoUnirse>;
  analitica?: Analitica;
}

/**
 * «Unirme» (AC-42.6): seis casillas y la ayuda «apunta la cámara de tu teléfono al QR». La cámara **no** se abre dentro de la
 * página (`camera=()` del comensal, T-4.17): la cámara del teléfono abre el enlace del QR y el enlace abre Carta. Las cifras
 * sólo viven en este estado mientras la hoja está abierta.
 */
export function HojaUnirme({ abierta, onCerrar, numeroMesa, aviso = null, sinCifras = false, onUnirse, analitica }: PropsHojaUnirme) {
  const [cifras, setCifras] = useState('');
  const [problema, setProblema] = useState<string | null>(null);
  const [enCurso, setEnCurso] = useState(false);
  const yaEnviando = useRef(false);
  const alTocar = useAlUnirse(abierta);
  const conRenglones = useEstadoTextos().publicados !== null;
  const caja = useRef<HTMLDivElement>(null);
  // Llegan con el teclado abierto y empujan el botón: como si se volviera al campo, `compartido/teclado.ts` vuelve a medir.
  useEffect(() => {
    const campo = document.activeElement;
    if (conRenglones && campo && caja.current?.contains(campo)) campo.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  }, [conRenglones]);
  useEffect(() => {
    if (!abierta) {
      setCifras('');
      setProblema(null);
    }
  }, [abierta]);

  const completa = sinCifras || cifras.length === CIFRAS_DE_LA_LLAVE;
  const enviar = async () => {
    if (!completa || yaEnviando.current || !alTocar()) return;
    yaEnviando.current = true;
    setEnCurso(true);
    setProblema(null);
    try {
      const r = await onUnirse(cifras);
      if (r.ok) return;
      if (r.motivo === 'ocupado') return;
      setProblema(MENSAJES_UNIRSE[r.motivo]);
      // Con unas cifras que no valen se vuelve a escribir desde el principio; con un fallo de red o con la mesa llena se conservan: el código es bueno.
      if (r.motivo === 'codigo_incorrecto' || r.motivo === 'llave_vencida') setCifras('');
    } finally {
      yaEnviando.current = false;
      setEnCurso(false);
    }
  };

  return (
    <HojaInferior abierta={abierta} onCerrar={() => !enCurso && onCerrar()} titulo={numeroMesa !== null ? `Unirme a la mesa ${numeroMesa}` : 'Unirme a la mesa'} etiquetaCerrar="Cerrar">
      <div ref={caja} className={conRenglones ? `${estilos.hoja} ${estilos.conRenglones}` : estilos.hoja}>
        {aviso && (
          <p className={estilos.aviso} role="status">
            {aviso}
          </p>
        )}
        {!sinCifras && (
          <>
            <p className={estilos.texto}>Pídele a tu mesero, o a alguien de tu mesa, que te dé la entrada y escribe las seis cifras que ve en su pantalla.</p>
            <CasillasCifras valor={cifras} onCambio={(c) => (setCifras(c), setProblema(null))} onEnviar={() => void enviar()} disabled={enCurso} />
            <p className={estilos.ayuda}>O apunta la cámara de tu teléfono al QR de su pantalla.</p>
          </>
        )}
        {problema && (
          <p className={estilos.error} role="alert" data-junto-al-campo={conRenglones ? '' : undefined}>
            {problema}
          </p>
        )}
        <AlUnirse analitica={analitica}>
          {/* Con el teclado abierto se deja a la vista junto con las casillas (T-4.104) y los renglones (AC-49.9). */}
          <Boton ancho cargando={enCurso} disabled={!completa} onClick={() => void enviar()} data-junto-al-campo>
            Entrar a la mesa
          </Boton>
        </AlUnirse>
      </div>
    </HojaInferior>
  );
}

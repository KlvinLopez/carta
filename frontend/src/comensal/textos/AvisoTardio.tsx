import { useEffect, useLayoutEffect, useRef } from 'react';

import { Boton, HojaInferior } from '../../compartido/componentes';
import { textoPlano, Trozos, type TrozoTexto } from '../../compartido/textos/TextoLegal';
import type { Analitica } from '../analitica/cola';
import estilosLlave from '../llave/Llave.module.css';
import { ESPERA_TRAS_LLEGAR_MS } from './AlUnirse';
import { AvisoCorto } from './AvisoCorto';
import estilos from './Textos.module.css';
import type { TextosPublicados } from './textosDelComensal';

/** Lo que acaba de salir no responde a un toque que iba a lo que había antes: ni la tarjeta ni la hoja. */
function useSiNoVaPegado(visible: boolean) {
  const desde = useRef(0);
  useLayoutEffect(() => {
    if (visible) desde.current = performance.now();
  }, [visible]);
  return (hacer: () => void) => () => {
    if (performance.now() - desde.current >= ESPERA_TRAS_LLEGAR_MS) hacer();
  };
}

/** El aviso corto empieza por su título (lo ata `tests/unit/test_textos_del_comensal.py`): no se escribe otro aquí. */
const titulo = (textos: TextosPublicados): TrozoTexto[] => {
  const primero = textos.aviso[0]!;
  return 'trozos' in primero ? primero.trozos : [];
};

/**
 * A quien se unió sin que el aviso llegara (AC-49.11): una tarjeta en la mesa, con las de «Entró Beto», que no mueve ni tapa
 * lo que está haciendo. Su uso se cuenta desde que toca «Entendido», con el aviso entero delante; hasta entonces, nada.
 */
export function TarjetaAvisoTardio({ textos, onLeer, onAhoraNo }: { textos: TextosPublicados; onLeer: () => void; onAhoraNo: () => void }) {
  const siNoVaPegado = useSiNoVaPegado(true); // sale sola, arriba, donde quizá ya iba un dedo
  return (
    <div className={estilosLlave.tarjeta} role="status">
      <p className={estilosLlave.tarjetaTexto}>
        <Trozos trozos={titulo(textos)} />
      </p>
      <div className={estilosLlave.acciones}>
        <button type="button" className={estilosLlave.accion} onClick={siNoVaPegado(onLeer)}>
          Leer el aviso
        </button>
        <button type="button" className={estilosLlave.accion} onClick={siNoVaPegado(onAhoraNo)}>
          Ahora no
        </button>
      </div>
    </div>
  );
}

export interface PropsHojaAvisoTardio {
  textos: TextosPublicados | null;
  abierta: boolean;
  /** Tocó «Entendido»: con eso dice que sí a lo que dejó encendido, y desde ahí se cuenta. */
  onEntendido: () => void;
  /** La cerró de otra forma: es lo mismo que «Ahora no». */
  onCerrar: () => void;
  analitica: Analitica;
}

/** El aviso entero, con su interruptor. La tarjeta que lo abrió ya no está al cerrarlo: el foco va al título de la pantalla. */
export function HojaAvisoTardio({ textos, abierta, onEntendido, onCerrar, analitica }: PropsHojaAvisoTardio) {
  // El segundo de un doble toque en «Leer el aviso» cae fuera de la hoja, que lo cerraría sin que se leyera.
  const siNoVaPegado = useSiNoVaPegado(abierta);
  const estaba = useRef(false);
  useEffect(() => {
    if (estaba.current && !abierta && (!document.activeElement || document.activeElement === document.body)) {
      // Con un platillo abierto hay dos títulos y el primero, el del menú de abajo, está inerte.
      [...document.querySelectorAll<HTMLElement>('main h1')].find((h1) => !h1.closest('[inert]'))?.focus({ preventScroll: true });
    }
    estaba.current = abierta;
  }, [abierta]);
  if (!textos) return null;
  return (
    <HojaInferior abierta={abierta} onCerrar={siNoVaPegado(onCerrar)} titulo={textoPlano(titulo(textos))} etiquetaCerrar="Cerrar el aviso">
      <div className={estilos.hoja}>
        <AvisoCorto bloques={textos.aviso.slice(1)} enRevision={textos.enRevision} analitica={analitica} />
        <Boton ancho onClick={siNoVaPegado(onEntendido)}>
          Entendido
        </Boton>
      </div>
    </HojaInferior>
  );
}

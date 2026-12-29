import { useEffect, useLayoutEffect, useRef } from 'react';

import { Boton, HojaInferior } from '../../compartido/componentes';
import { textoPlano, Trozos, type TrozoTexto } from '../../compartido/textos/TextoLegal';
import type { Analitica } from '../analitica/cola';
import estilosLlave from '../llave/Llave.module.css';
import { ESPERA_TRAS_LLEGAR_MS } from './AlUnirse';
import { AvisoCorto } from './AvisoCorto';
import estilos from './Textos.module.css';
import type { TextosPublicados } from './textosDelComensal';

/** El aviso corto empieza por su título (lo ata `tests/unit/test_textos_del_comensal.py`): no se escribe otro aquí. */
const titulo = (textos: TextosPublicados): TrozoTexto[] => {
  const primero = textos.aviso[0]!;
  return primero.tipo === 'parrafo' || primero.tipo === 'titulo' ? primero.trozos : [];
};

/**
 * A quien se unió sin que el aviso llegara (AC-49.11): una tarjeta en la mesa, con las de «Entró Beto», que no mueve ni tapa
 * lo que está haciendo. Se tiene por enseñado al abrirlo entero, no al salir la tarjeta: hasta entonces no se cuenta nada.
 */
export function TarjetaAvisoTardio({ textos, onLeer, onAhoraNo }: { textos: TextosPublicados; onLeer: () => void; onAhoraNo: () => void }) {
  // Sale sola, arriba, donde quizá ya iba un dedo.
  const desde = useRef(0);
  useLayoutEffect(() => {
    desde.current = performance.now();
  }, []);
  const siNoVaPegado = (hacer: () => void) => () => {
    if (performance.now() - desde.current >= ESPERA_TRAS_LLEGAR_MS) hacer();
  };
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

/** El aviso entero, con su interruptor. La tarjeta que lo abrió ya no está al cerrarlo: el foco va al título de la pantalla. */
export function HojaAvisoTardio({ textos, abierta, onCerrar, analitica }: { textos: TextosPublicados | null; abierta: boolean; onCerrar: () => void; analitica: Analitica }) {
  const estaba = useRef(false);
  useEffect(() => {
    if (estaba.current && !abierta && (!document.activeElement || document.activeElement === document.body)) {
      document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    }
    estaba.current = abierta;
  }, [abierta]);
  if (!textos) return null;
  return (
    <HojaInferior abierta={abierta} onCerrar={onCerrar} titulo={textoPlano(titulo(textos))} etiquetaCerrar="Cerrar el aviso">
      <div className={estilos.hoja}>
        <AvisoCorto bloques={textos.aviso.slice(1)} enRevision={textos.enRevision} analitica={analitica} />
        <Boton ancho onClick={onCerrar}>
          Entendido
        </Boton>
      </div>
    </HojaInferior>
  );
}

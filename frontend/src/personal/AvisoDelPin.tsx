import { useEffect, useRef, useState } from 'react';

import { Boton, HojaInferior } from '../compartido/componentes';
import { TextoLegal } from '../compartido/textos/TextoLegal';
import estilos from './Personal.module.css';
import type { AvisoPersonal, ServicioOp } from './servicio';
import { useRepetirLectura } from './useRepetirLectura';

const EN_REVISION = 'Texto en revisión: todavía no vale.';

function Completo({ servicio, slug }: { servicio: ServicioOp; slug: string }) {
  const [aviso, setAviso] = useState<AvisoPersonal | null>(null);
  const [fallo, anotar] = useRepetirLectura((signal) => leer(signal));
  const control = useRef<AbortController | null>(null);
  const texto = useRef<HTMLDivElement>(null);

  async function leer(signal: AbortSignal) {
    try {
      const recibido = await servicio.avisoPersonal(slug, signal);
      if (signal.aborted) return;
      setAviso(recibido);
      anotar(null);
    } catch (error) {
      if (!signal.aborted) anotar(error);
    }
  }

  useEffect(() => {
    const suyo = new AbortController();
    control.current = suyo;
    void leer(suyo.signal);
    return () => suyo.abort();
  }, [servicio, slug]);

  // «Volver a intentar» se va al llegar el texto: si tenía el foco, se queda dentro de la hoja.
  useEffect(() => {
    const hoja = texto.current?.closest('[role="dialog"]');
    if (hoja && !hoja.contains(document.activeElement)) texto.current?.focus({ preventScroll: true });
  }, [aviso]);

  if (aviso) {
    return (
      <div ref={texto} tabIndex={-1} className={estilos.avisoEnHoja}>
        {aviso.en_revision && <p className={estilos.enRevision}>{EN_REVISION}</p>}
        <TextoLegal bloques={aviso.bloques} nivel={3} />
      </div>
    );
  }
  if (fallo === null) {
    return (
      <p className={estilos.ayuda} role="status">
        Abriendo el aviso…
      </p>
    );
  }
  return (
    <>
      <p className={estilos.error} role="alert">
        No pudimos abrir el aviso.
      </p>
      <Boton ancho onClick={() => control.current && void leer(control.current.signal)}>
        Volver a intentar
      </Boton>
    </>
  );
}

/**
 * El aviso de privacidad de quien atiende (T-4.115, AC-49.13): el corto, que llega con la lista de nombres, y el completo
 * a un toque en una hoja, sin perder el nombre elegido ni el PIN. Va **después** de lo que se toca para entrar.
 */
export function AvisoDelPin({ servicio, slug, aviso }: { servicio: ServicioOp; slug: string; aviso: AvisoPersonal }) {
  const [abierta, setAbierta] = useState(false);
  return (
    <div className={estilos.avisoLegal}>
      {aviso.en_revision && <p className={estilos.enRevision}>{EN_REVISION}</p>}
      <TextoLegal bloques={aviso.bloques} />
      <Boton variante="secundario" ancho onClick={() => setAbierta(true)}>
        Aviso de privacidad
      </Boton>
      <HojaInferior abierta={abierta} onCerrar={() => setAbierta(false)} titulo="Aviso de privacidad">
        {abierta && <Completo servicio={servicio} slug={slug} />}
      </HojaInferior>
    </div>
  );
}

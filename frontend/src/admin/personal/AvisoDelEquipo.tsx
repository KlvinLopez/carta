import { useId, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { TextoLegal } from '../../compartido/textos/TextoLegal';
import c from '../gestion/Gestion.module.css';
import { useAvisoDelEquipo, type ServicioAvisoEquipo } from './servicioAviso';

/**
 * «El aviso que leerá tu equipo» (T-4.115, AC-49.15): el corto y el completo con los datos de su restaurante, para leerlo
 * y enseñarlo antes de dar de alta a alguien. Se abre en su sitio, sin hoja: sirve igual dentro del alta (T-4.117). Con
 * los textos sin publicar no pinta nada.
 */
export function AvisoDelEquipo({ servicio, restauranteId }: { servicio: ServicioAvisoEquipo; restauranteId: string }) {
  const aviso = useAvisoDelEquipo(servicio, restauranteId);
  const [abierto, setAbierto] = useState(false);
  const titulo = useId();
  const texto = useId();
  if (!aviso?.publicados) return null;
  return (
    <section className={c.seccion} aria-labelledby={titulo}>
      <h2 id={titulo} className={c.subtitulo}>
        El aviso que leerá tu equipo
      </h2>
      {aviso.corto && aviso.completo ? (
        <>
          <p className={c.ayuda}>Es lo que cada persona ve donde escribe su PIN. Puedes leerlo y enseñárselo antes de darla de alta.</p>
          <Boton variante="secundario" ancho aria-expanded={abierto} aria-controls={texto} onClick={() => setAbierto((v) => !v)}>
            {abierto ? 'Ocultar el aviso' : 'Leer el aviso'}
          </Boton>
          {abierto && (
            <div id={texto} className={c.avisoLegal}>
              {aviso.en_revision && <p className={c.ayuda}>Texto en revisión: todavía no vale.</p>}
              <h3 className={c.subtitulo}>En la pantalla del PIN</h3>
              <TextoLegal bloques={aviso.corto} nivel={4} />
              <h3 className={c.subtitulo}>Al tocar «Aviso de privacidad»</h3>
              <TextoLegal bloques={aviso.completo} nivel={4} />
            </div>
          )}
        </>
      ) : (
        // Sin tocar nada: el dueño tiene que saber que su equipo no lo está viendo.
        <p className={c.ayuda}>No pudimos armar el aviso de tu equipo.</p>
      )}
    </section>
  );
}

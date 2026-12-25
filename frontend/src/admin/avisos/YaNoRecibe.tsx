import { Link, useLocation } from 'react-router-dom';

import { quitarMarca } from '../../avisos/esteTelefono';
import { YA_NO_RECIBE } from '../../avisos/textos';
import { Boton, clasesBoton } from '../../compartido/componentes/Boton';
import c from '../gestion/Gestion.module.css';
import { useEsteTelefono } from './EsteTelefono';

/**
 * El cartel de quien abre el panel en un teléfono que dejó de recibir (AC-45.24). Ofrece activarlo y no lo activa solo.
 * «Dejar así» olvida que aquí hubo avisos: si se quitó a propósito desde otro aparato, no se repite en cada visita.
 */
export function YaNoRecibe() {
  const { como, revisar } = useEsteTelefono();
  const { pathname } = useLocation();
  // En Ajustes lo dice la propia tarjeta de avisos.
  if (como?.estado !== 'ya-no-recibe' || pathname === '/admin/ajustes') return null;
  return (
    <section className={c.seccion} aria-label="Avisos de este teléfono">
      <p role="status">{YA_NO_RECIBE}</p>
      <Link to="/admin/ajustes#avisos" className={clasesBoton({ ancho: true })}>
        Activar
      </Link>
      <Boton
        variante="fantasma"
        ancho
        onClick={() => {
          quitarMarca();
          void revisar();
        }}
      >
        Dejar así
      </Boton>
    </section>
  );
}

import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

import { Boton } from '../../compartido/componentes';
import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import b from './Baja.module.css';
import { HojaBaja } from './HojaBaja';

/** Lo último de Ajustes, sólo para el dueño (AC-44.2): apagar el restaurante, sin llamar la atención. */
export function SeccionBaja({ restaurante }: { restaurante: Restaurante }) {
  const [hoja, setHoja] = useState<{ entroOtraVez: boolean } | null>(null);
  const [consulta, setConsulta] = useSearchParams();
  const ubicacion = useLocation();
  const vuelta = consulta.get('baja') === restaurante.id;

  // La vuelta del enlace del correo abre la hoja una vez; fuera de la barra, recargar no la vuelve a abrir.
  useEffect(() => {
    if (!vuelta) return;
    setHoja({ entroOtraVez: (ubicacion.state as { entroOtraVez?: unknown } | null)?.entroOtraVez === true });
    consulta.delete('baja');
    setConsulta(consulta, { replace: true });
  }, [vuelta]);

  return (
    <section className={b.seccion} aria-labelledby="titulo-baja">
      <h2 id="titulo-baja" className={b.tituloSeccion}>
        Dar de baja el restaurante
      </h2>
      <p className={c.ayuda}>
        Si vas a dejar de usar Carta en {restaurante.nombre}, aquí puedes dar la baja. Tus datos quedan guardados y puedes
        volver a abrir.
      </p>
      <Boton variante="secundario" ancho className={b.largo} onClick={() => setHoja({ entroOtraVez: false })}>
        Dar de baja {restaurante.nombre}
      </Boton>
      {hoja && <HojaBaja restaurante={restaurante} entroOtraVez={hoja.entroOtraVez} onCerrar={() => setHoja(null)} />}
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { mandarConRespuestas, noConoceElRenglon } from '../menu/marchaAtras';
import c from './Alta.module.css';
import { aResultado, categoriasConPlatillos, contarPlatillos, preciosPorRevisar, validar, type Borrador } from './borrador';
import type { ServicioAlta } from './servicio';
import type { Importacion, Restaurante } from './tipos';

/** Sólo este motivo dice que la carta se borró (T-4.80). Cualquier otro 404 puede pasarse, y dar por
 *  perdida la carta tira lo que la persona ya corrigió. */
const seBorro = (e: unknown) =>
  e instanceof ErrorApi && e.estado === 404 && e.detalles.motivo === 'carta_borrada' ? e.message : null;

/** El servidor es de una versión anterior y no conoce «¿Qué lleva?», quizá junto con los «No lo lleva». Son palabras del dueño:
 *  no se publica la carta sin ellas, se le dice (`test_marcha_atras_propuestas.py`). */
function noGuardaElRenglon(e: unknown): boolean {
  if (!(e instanceof ErrorApi) || e.estado !== 422) return false;
  const { errores } = e.detalles as { errores?: { campo?: unknown; tipo?: unknown }[] };
  return Array.isArray(errores) && errores.some(noConoceElRenglon);
}
const SIN_EL_RENGLON =
  'Por ahora no podemos guardar «¿Qué lleva?». Inténtalo más tarde, o borra lo que pusiste ahí para crear tu menú con lo demás.';

/** Un componente aparte, para que el aviso sea un elemento nuevo: en el mismo sitio, React convertiría en
 *  aviso el párrafo de debajo del título, y un lector de pantalla no siempre lee ese cambio. */
function YaNoEsta({ mensaje, alSubirOtraVez }: { mensaje: string; alSubirOtraVez: () => void }) {
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => titulo.current?.focus(), []);
  return (
    <section className={c.paso} aria-labelledby="titulo-confirmar">
      <header className={c.encabezadoPaso}>
        <h2 id="titulo-confirmar" ref={titulo} tabIndex={-1} className={c.tituloPaso}>
          No pudimos crear tu menú
        </h2>
        <p className={c.mensajeError} role="alert">
          {mensaje}
        </p>
      </header>
      <div className={c.acciones}>
        <Boton ancho onClick={alSubirOtraVez}>
          Subir mi carta otra vez
        </Boton>
      </div>
    </section>
  );
}

/** Paso 4 · Confirmar: aquí, y sólo aquí, el borrador pasa a ser el menú (INV-9). */
export default function PasoConfirmar({
  servicio,
  restaurante,
  importacion,
  borrador,
  alVolver,
  alConfirmar,
  alSubirOtraVez,
}: {
  servicio: ServicioAlta;
  restaurante: Restaurante;
  importacion: Importacion;
  borrador: Borrador;
  alVolver: () => void;
  /** `yaConfirmada`: el 409 se resolvió porque otra pestaña (o un toque anterior) ya la había confirmado. */
  alConfirmar: (yaConfirmada: boolean) => void;
  /** La carta ya no está en el servidor: sólo queda subirla de nuevo. */
  alSubirOtraVez: () => void;
}) {
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [yaNoEsta, setYaNoEsta] = useState<string | null>(null);
  const platillos = contarPlatillos(borrador);
  const porRevisar = preciosPorRevisar(borrador);
  const hayProblemas = validar(borrador).length > 0;

  async function confirmar() {
    setEnviando(true);
    setError(null);
    try {
      await mandarConRespuestas(aResultado(borrador), (carta) =>
        servicio.confirmarImportacion(restaurante.id, importacion.id, carta),
      );
      alConfirmar(false);
    } catch (e) {
      // Nadie la confirmó en 30 días y se borró (T-4.80): el mensaje lo dice el servidor.
      let perdida = seBorro(e);
      if (e instanceof ErrorApi && e.estado === 409) {
        // Un toque doble o una respuesta perdida: si ya quedó confirmada, seguimos.
        try {
          const actual = await servicio.consultarImportacion(restaurante.id, importacion.id);
          if (actual.estado === 'confirmado') {
            alConfirmar(true);
            return;
          }
          // Se estaba borrando justo ahora: una lista ya no vuelve a fallar por otra cosa.
          if (actual.estado === 'fallido') perdida = actual.error_mensaje ?? e.message;
        } catch (alConsultar) {
          perdida = seBorro(alConsultar); // si es otro fallo, se cae al mensaje del 409
        }
      }
      if (perdida) {
        setYaNoEsta(perdida);
        return;
      }
      if (noGuardaElRenglon(e)) setError(SIN_EL_RENGLON);
      else setError(e instanceof ErrorApi ? e.message : 'No pudimos crear tu menú. Inténtalo de nuevo.');
      setEnviando(false);
    }
  }

  if (yaNoEsta) return <YaNoEsta mensaje={yaNoEsta} alSubirOtraVez={alSubirOtraVez} />;

  return (
    <section className={c.paso} aria-labelledby="titulo-confirmar">
      <header className={c.encabezadoPaso}>
        <h2 id="titulo-confirmar" className={c.tituloPaso}>
          ¿Todo listo para crear tu menú?
        </h2>
        <p className={c.textoPaso}>Al confirmar, esto es lo que verán tus comensales. Podrás editarlo cuando quieras.</p>
      </header>
      <dl className={c.resumen}>
        <div>
          <dt>Categorías</dt>
          <dd>{categoriasConPlatillos(borrador).length}</dd>
        </div>
        <div>
          <dt>Platillos</dt>
          <dd>{platillos}</dd>
        </div>
      </dl>
      {porRevisar > 0 && (
        <p className={c.aviso} role="note">
          Aún tienes {porRevisar} {porRevisar === 1 ? 'precio sin revisar' : 'precios sin revisar'}. Puedes confirmar y
          corregirlos después, pero conviene mirarlos ahora.
        </p>
      )}
      {error && (
        <p className={c.mensajeError} role="alert">
          {error}
        </p>
      )}
      <div className={c.acciones}>
        <Boton ancho cargando={enviando} disabled={hayProblemas} onClick={() => void confirmar()}>
          Confirmar y crear mi menú
        </Boton>
        <Boton ancho variante="fantasma" disabled={enviando} onClick={alVolver}>
          Seguir editando
        </Boton>
      </div>
    </section>
  );
}

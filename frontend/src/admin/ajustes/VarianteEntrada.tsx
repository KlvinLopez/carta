import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import h from './Horario.module.css';
import type { ServicioAjustes } from './servicio';

type Variante = Restaurante['variante_entrada'];

const OPCIONES: { valor: Variante; titulo: string; ayuda: string }[] = [
  {
    valor: 'segura',
    titulo: 'Segura (recomendada)',
    ayuda: 'A la mesa sólo entra quien tiene la llave que enseña tu personal o un compañero de mesa. Escanear el QR sólo enseña el menú.',
  },
  {
    valor: 'comoda',
    titulo: 'Cómoda',
    ayuda:
      'Además, quien escanea una mesa nueva (libre, o abierta hace menos de 20 minutos y sin comandas atendidas) se une con sólo tocar «Unirme». Una mesa marcada con «No había nadie» sigue pidiendo la llave.',
  },
];

/**
 * Cómo se entra a una mesa (AC-42.14, US-42): la variante segura por omisión y la cómoda si el dueño la elige. Sólo el
 * propietario la cambia y el contrato no publica el rol, así que la palabra es del servidor: a otro operador su `PATCH`
 * responde el 404 de siempre, no cambia nada y la sección desaparece, sin reintento. El cambio aplica a la siguiente
 * persona que se une, no a quien ya está en una mesa.
 */
export function VarianteEntrada({
  servicio,
  restaurante,
  alGuardar,
}: {
  servicio: ServicioAjustes;
  restaurante: Restaurante;
  alGuardar: (nuevo: Restaurante) => void;
}) {
  // Sólo lo que se eligió aquí: lo guardado puede cambiar debajo (otra persona) y guardar no lo debe regresar.
  const [cambiada, setCambiada] = useState<Variante | null>(null);
  const elegida = cambiada ?? restaurante.variante_entrada;
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [guardado, setGuardado] = useState(false);
  const [oculta, setOculta] = useState(false);
  if (oculta) return null;
  const hayCambio = elegida !== restaurante.variante_entrada;

  async function guardar() {
    setEnviando(true);
    setError(null);
    try {
      const nuevo = await servicio.cambiar(restaurante.id, { variante_entrada: elegida });
      alGuardar(nuevo);
      setCambiada(null);
      setGuardado(true);
    } catch (e) {
      // Quien no es el propietario recibe el 404 de siempre: la sección no es suya.
      if (e instanceof ErrorApi && e.estado === 404) setOculta(true);
      else setError(mensajeDe(e, 'No pudimos guardar la forma de entrar. Inténtalo de nuevo.'));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section className={c.seccion} aria-labelledby="titulo-variante">
      <h2 id="titulo-variante" className={c.subtitulo}>
        Cómo se entra a una mesa
      </h2>
      <p className={c.ayuda}>El cambio aplica a la siguiente persona que se una; quien ya está en una mesa sigue como estaba.</p>
      <fieldset className={h.opciones} disabled={enviando}>
        <legend className={h.etiquetaCampo}>Entrada a la mesa</legend>
        {OPCIONES.map((o) => (
          <label key={o.valor} className={h.opcion}>
            <input
              type="radio"
              name="variante-entrada"
              value={o.valor}
              checked={elegida === o.valor}
              onChange={() => {
                setCambiada(o.valor === restaurante.variante_entrada ? null : o.valor);
                setGuardado(false);
              }}
            />
            <span>
              <span className={h.tituloOpcion}>{o.titulo}</span>
              <span className={c.ayuda}>{o.ayuda}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {error && (
        <p className={c.error} role="alert">
          {error}
        </p>
      )}
      {guardado && (
        <p className={c.exito} role="status">
          Guardado. Aplica a la siguiente persona que se una.
        </p>
      )}
      <Boton type="button" ancho cargando={enviando} disabled={!hayCambio} onClick={() => void guardar()}>
        Guardar forma de entrar
      </Boton>
    </section>
  );
}

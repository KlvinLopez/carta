import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import type { ErrorApi } from '../../compartido/http';
import type { Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { useFocoAlGuardar, useGuardadoConDuda } from '../gestion/useGuardadoConDuda';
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
  const rid = restaurante.id;
  const g = useGuardadoConDuda<Restaurante, Variante>({
    rid,
    seccion: 'variante',
    boton: 'Guardar forma de entrar',
    restaurante,
    alGuardar,
    leer: (signal) => servicio.leer(rid, signal),
    mandar: (variante_entrada, signal) => servicio.cambiar(rid, { variante_entrada }, signal),
    deLaSeccion: (r) => (OPCIONES.some((o) => o.valor === r?.variante_entrada) ? { variante_entrada: r.variante_entrada } : null),
    yaQuedo: (r, variante) => r.variante_entrada === variante,
    alQuedar: () => setCambiada(null),
  });
  const foco = useFocoAlGuardar<HTMLElement>(g.listo, g.ocupado);
  // Sólo lo que se eligió aquí: lo guardado puede cambiar debajo (otra persona) y guardar no lo debe regresar.
  const [cambiada, setCambiada] = useState<Variante | null>(() => g.duda ?? null);
  const elegida = cambiada ?? restaurante.variante_entrada;
  const [oculta, setOculta] = useState(false);
  if (oculta) return null;
  const hayCambio = elegida !== restaurante.variante_entrada || g.duda !== undefined;

  function rechazado(error: ErrorApi) {
    // Quien no es el propietario recibe el 404 de siempre: la sección no es suya.
    if (error.estado !== 404) return mensajeDe(error, 'No pudimos guardar la forma de entrar. Inténtalo de nuevo.');
    g.corregirDuda(() => undefined);
    setOculta(true);
    return null;
  }

  function guardar() {
    if (g.enCamino()) return;
    foco.esperar();
    g.enviar(() => g.mandar(elegida, rechazado));
  }

  return (
    <section ref={foco.seccion} className={c.seccion} aria-labelledby="titulo-variante">
      <h2 id="titulo-variante" className={c.subtitulo}>
        Cómo se entra a una mesa
      </h2>
      <p className={c.ayuda}>El cambio aplica a la siguiente persona que se una; quien ya está en una mesa sigue como estaba.</p>
      <fieldset className={h.opciones} disabled={g.ocupado}>
        <legend className={h.etiquetaCampo}>Entrada a la mesa</legend>
        {OPCIONES.map((o) => (
          <label key={o.valor} className={h.opcion}>
            <input
              type="radio"
              name="variante-entrada"
              value={o.valor}
              checked={elegida === o.valor}
              onChange={() => {
                // Con algo en duda, volver a lo de antes también es un cambio que hay que mandar.
                setCambiada(!g.duda && o.valor === restaurante.variante_entrada ? null : o.valor);
                g.quitarListo();
              }}
            />
            <span>
              <span className={h.tituloOpcion}>{o.titulo}</span>
              <span className={c.ayuda}>{o.ayuda}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {g.aviso && (
        <p className={c.error} role="alert">
          {g.aviso}
        </p>
      )}
      {g.listo && (
        <p ref={foco.mensaje} tabIndex={-1} className={c.exito} role="status">
          Guardado. Aplica a la siguiente persona que se una.
        </p>
      )}
      <Boton type="button" ancho conservarFoco cargando={g.ocupado} disabled={!hayCambio && !g.ocupado} onClick={guardar}>
        Guardar forma de entrar
      </Boton>
    </section>
  );
}

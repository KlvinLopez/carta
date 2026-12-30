import { useState } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { AvisoEnDuda } from '../gestion/AvisoEnDuda';
import { useCrearUnaVez } from '../gestion/useCrearUnaVez';
import { aclaraLasMesas, lugarDeMesas, mismoPedido, recuperarPedido, sinLaDuda, textoDeDuda, yaEstaban, type PedidoDeMesas } from '../mesas/pedido';
import c from './Alta.module.css';
import { guardarComoArchivo } from './descarga';
import type { ServicioAlta } from './servicio';
import { TOPES, type Mesa, type Restaurante } from './tipos';

function Contador({
  etiqueta,
  valor,
  minimo,
  maximo,
  alCambiar,
  deshabilitado,
}: {
  etiqueta: string;
  valor: number;
  minimo: number;
  maximo: number;
  alCambiar: (valor: number) => void;
  deshabilitado?: boolean;
}) {
  // Mientras se teclea se conserva el texto crudo (vaciar el campo para escribir 12 es legítimo);
  // el rango se aplica al salir del campo o con los botones.
  const [texto, setTexto] = useState<string | null>(null);
  const acotar = (n: number) => Math.min(maximo, Math.max(minimo, Math.round(n) || minimo));
  const poner = (n: number) => {
    setTexto(null);
    alCambiar(acotar(n));
  };
  return (
    <div className={c.campo}>
      <span className={c.etiqueta} id={`et-${etiqueta}`}>
        {etiqueta}
      </span>
      <div className={c.contador} role="group" aria-labelledby={`et-${etiqueta}`}>
        <button
          type="button"
          className={c.herramienta}
          aria-label={`Menos ${etiqueta.toLowerCase()}`}
          disabled={deshabilitado || valor <= minimo}
          onClick={() => poner(valor - 1)}
        >
          <span aria-hidden="true">−</span>
        </button>
        <input
          className={`${c.entrada} ${c.numero}`}
          type="number"
          inputMode="numeric"
          min={minimo}
          max={maximo}
          value={texto ?? valor}
          aria-label={etiqueta}
          disabled={deshabilitado}
          onChange={(ev) => {
            setTexto(ev.target.value);
            const n = Number(ev.target.value);
            // Mientras el número sea válido, el valor real sigue lo que se teclea.
            if (ev.target.value !== '' && Number.isInteger(n) && n >= minimo && n <= maximo) alCambiar(n);
          }}
          onBlur={() => poner(Number(texto ?? valor))}
        />
        <button
          type="button"
          className={c.herramienta}
          aria-label={`Más ${etiqueta.toLowerCase()}`}
          disabled={deshabilitado || valor >= maximo}
          onClick={() => poner(valor + 1)}
        >
          <span aria-hidden="true">+</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Paso 5 · Mesas: cuántas son y el PDF con los QR (descargado con el token, no con un enlace). Si se pierde la respuesta,
 * se repite el mismo pedido sin crear el doble (T-4.134).
 */
export default function PasoMesas({
  servicio,
  restaurante,
  mesas,
  alCrear,
  alContinuar,
}: {
  servicio: ServicioAlta;
  restaurante: Restaurante;
  mesas: Mesa[];
  alCrear: (mesas: Mesa[]) => void;
  alContinuar: () => void;
}) {
  const alta = useCrearUnaVez<PedidoDeMesas, Mesa[]>({
    lugar: lugarDeMesas(restaurante.id),
    async mandar(pedido, unaVez, signal) {
      const nuevas = await servicio.crearMesas(restaurante.id, pedido, signal, unaVez);
      if (!Array.isArray(nuevas)) throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'La respuesta llegó incompleta.');
      return nuevas;
    },
    recordar: (pedido) => pedido,
    recuperar: recuperarPedido,
    aclara: aclaraLasMesas,
    ids: (nuevas) => nuevas.map((m) => m.id),
    releer: (ids, signal) => servicio.consultarMesas(restaurante.id, ids, signal),
    alCrear(nuevas, { repetida, otro, cambio }) {
      setAviso(cambio || (repetida && otro) ? yaEstaban(nuevas) : null);
      alCrear(nuevas);
    },
    alNegar: (e) => setError(e.message),
    alQuitarLaDuda(porque, datos) {
      setError(sinLaDuda(porque, datos));
      return true;
    },
  });
  const { duda } = alta;
  const [cantidad, setCantidad] = useState(duda?.pedido?.cantidad ?? 8);
  const [capacidad, setCapacidad] = useState(duda?.pedido?.capacidad ?? 4);
  const [descargando, setDescargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const creadas = mesas.length > 0;
  const elMismo = mismoPedido(duda?.pedido, { cantidad, capacidad });

  function crear() {
    setError(null);
    void alta.crear({ cantidad, capacidad });
  }

  /** Quien cambia los números ya no quiere que salga solo lo de antes. */
  const alCambiar = (poner: (n: number) => void) => (n: number) => {
    poner(n);
    if (n !== (poner === setCantidad ? cantidad : capacidad)) alta.pausar();
  };

  async function descargar() {
    setDescargando(true);
    setError(null);
    try {
      guardarComoArchivo(await servicio.descargarQr(restaurante.id), 'qr-mesas.pdf');
    } catch (e) {
      setError(e instanceof ErrorApi ? e.message : 'No pudimos descargar tus QR. Inténtalo de nuevo.');
    } finally {
      setDescargando(false);
    }
  }

  return (
    <section className={c.paso} aria-labelledby="titulo-mesas">
      <header className={c.encabezadoPaso}>
        <h2 id="titulo-mesas" className={c.tituloPaso}>
          ¿Cuántas mesas tienes?
        </h2>
        <p className={c.textoPaso}>
          Creamos un QR por mesa. Imprímelos y pégalos: tus comensales piden desde su teléfono.
        </p>
      </header>
      {creadas ? (
        <div className={c.exito} role="status">
          <p>
            Creamos {mesas.length} {mesas.length === 1 ? 'mesa' : 'mesas'}. Descarga el PDF con los QR listos para
            imprimir.
          </p>
        </div>
      ) : (
        <div className={c.contadores}>
          <Contador etiqueta="Mesas" valor={cantidad} minimo={1} maximo={TOPES.mesas} alCambiar={alCambiar(setCantidad)} />
          <Contador
            etiqueta="Lugares por mesa"
            valor={capacidad}
            minimo={1}
            maximo={TOPES.capacidad}
            alCambiar={alCambiar(setCapacidad)}
          />
        </div>
      )}
      {aviso && (
        <p className={c.aviso} role="status">
          {aviso}
        </p>
      )}
      {error && (
        <p className={c.mensajeError} role="alert">
          {error}
        </p>
      )}
      {duda && !creadas && (
        <AvisoEnDuda enCamino={alta.enCamino} alComprobar={elMismo ? alta.comprobar : undefined}>
          {textoDeDuda(duda, elMismo ? undefined : 'Crear mesas')}
        </AvisoEnDuda>
      )}
      <div className={c.acciones}>
        {creadas ? (
          <>
            <Boton ancho cargando={descargando} onClick={() => void descargar()}>
              Descargar PDF de QR
            </Boton>
            <Boton ancho variante="secundario" onClick={alContinuar}>
              Continuar
            </Boton>
          </>
        ) : (
          <>
            <Boton ancho cargando={alta.enviando} onClick={crear}>
              Crear mesas
            </Boton>
            <Boton ancho variante="fantasma" onClick={alContinuar}>
              Omitir por ahora
            </Boton>
          </>
        )}
      </div>
    </section>
  );
}

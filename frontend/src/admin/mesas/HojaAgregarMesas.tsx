import { useState, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { HojaInferior } from '../../compartido/componentes/HojaInferior';
import { Campo } from '../alta/Campo';
import type { ErrorApi } from '../../compartido/http';
import { AvisoEnDuda } from '../gestion/AvisoEnDuda';
import { errorDeCampo, tipoDeError } from '../gestion/mensajes';
import c from '../gestion/Gestion.module.css';
import { mismoPedido, textoDeDuda } from './pedido';
import { TOPES_MESAS } from './servicio';
import type { useMesas } from './useMesas';

/** Entero estricto de un campo de texto: `''`, `1e2`, `3.5` o `-1` no valen. */
function entero(texto: string): number | null {
  return /^[0-9]{1,6}$/.test(texto.trim()) ? Number(texto.trim()) : null;
}

/**
 * «Agregar mesas»: cuántas y de qué capacidad (AC-21.1). El tope se valida aquí y lo repite el servidor. La cierra la
 * pantalla cuando las mesas quedan; en duda se puede cerrar y el aviso sigue en la lista.
 */
export function HojaAgregarMesas({
  activas,
  alta,
  fallo,
  alCerrar,
}: {
  activas: number;
  alta: ReturnType<typeof useMesas>['alta'];
  /** Por qué el servidor dijo que no. */
  fallo: ErrorApi | null;
  alCerrar: () => void;
}) {
  const { duda, enviando } = alta;
  const [cantidad, setCantidad] = useState(String(duda?.pedido?.cantidad ?? 4));
  const [capacidad, setCapacidad] = useState(String(duda?.pedido?.capacidad ?? 4));
  const [malaCantidad, setMalaCantidad] = useState<string | null>(null);
  const [errorCapacidad, setErrorCapacidad] = useState<string | null>(null);
  const deCantidad = fallo && (errorDeCampo(fallo, 'cantidad') ?? (tipoDeError(fallo) === 'limite_de_mesas' ? fallo.message : null));
  const errorCantidad = malaCantidad ?? deCantidad;
  const errorEnvio = fallo && !deCantidad ? fallo.message : null;
  const elMismo = mismoPedido(duda?.pedido, { cantidad: entero(cantidad) ?? 0, capacidad: entero(capacidad) ?? 0 });
  const caben = Math.max(0, TOPES_MESAS.activas - activas);

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    const n = entero(cantidad);
    const p = entero(capacidad);
    const malN =
      n === null || n < 1 || n > TOPES_MESAS.porLlamada
        ? `Escribe un número de 1 a ${TOPES_MESAS.porLlamada}.`
        : n > caben && !duda // en duda, las que faltan pueden ser las que ya están: lo dice el servidor
          ? `Puedes tener hasta ${TOPES_MESAS.activas} mesas activas; te caben ${caben} más.`
          : null;
    const malP = p === null || p < 1 || p > TOPES_MESAS.capacidad ? `Escribe un número de 1 a ${TOPES_MESAS.capacidad}.` : null;
    setMalaCantidad(malN);
    setErrorCapacidad(malP);
    if (malN || malP || n === null || p === null) return;
    alta.crear({ cantidad: n, capacidad: p });
  }

  return (
    <HojaInferior
      abierta
      onCerrar={alCerrar}
      titulo="Agregar mesas"
      descripcion="Creamos un QR por mesa, numeradas a continuación de las que ya tienes."
    >
      {/* Quien cambia los números ya no quiere que salga solo lo de antes. */}
      <form className={c.formulario} onSubmit={enviar} onChange={alta.pausar} noValidate>
        <Campo
          etiqueta="Cuántas mesas"
          inputMode="numeric"
          autoComplete="off"
          value={cantidad}
          onChange={(ev) => setCantidad(ev.target.value)}
          error={errorCantidad}
          ayuda={`Hasta ${TOPES_MESAS.porLlamada} por vez.`}
        />
        <Campo
          etiqueta="Lugares por mesa"
          inputMode="numeric"
          autoComplete="off"
          value={capacidad}
          onChange={(ev) => setCapacidad(ev.target.value)}
          error={errorCapacidad}
        />
        {errorEnvio && (
          <p className={c.error} role="alert">
            {errorEnvio}
          </p>
        )}
        {duda && (
          <AvisoEnDuda enCamino={alta.enCamino} alComprobar={elMismo ? alta.comprobar : undefined}>
            {textoDeDuda(duda, elMismo ? undefined : 'Crear mesas')}
          </AvisoEnDuda>
        )}
        <div className={c.accionesHoja}>
          <Boton type="submit" ancho cargando={enviando}>
            Crear mesas
          </Boton>
          <Boton variante="fantasma" ancho onClick={alCerrar} disabled={enviando}>
            {duda ? 'Cerrar' : 'Cancelar'}
          </Boton>
        </div>
      </form>
    </HojaInferior>
  );
}

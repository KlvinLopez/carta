import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { tipoDeError } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { useCrearUnaVez } from '../gestion/useCrearUnaVez';
import { useLista } from '../gestion/useLista';
import { aclaraLasMesas, lasDe, lugarDeMesas, recuperarPedido, sinLaDuda, yaEstaban, yaQuedaron, type PedidoDeMesas } from './pedido';
import type { Mesa, ServicioMesas } from './servicio';

const porNumero = (a: Mesa, b: Mesa) => a.numero - b.numero;
const NO_CARGARON = 'No pudimos cargar tus mesas. Inténtalo de nuevo.';

export interface CodigoNuevo {
  mesaId: string;
  numero: number;
  url: string;
}

/**
 * Estado de la pantalla de mesas. Regenerar sigue «el último que regenera gana» (T-1.5, B5): cada
 * petición por mesa lleva un número de turno y sólo la más reciente puede pintar el código nuevo; la
 * respuesta de una anterior se descarta, de modo que nunca se muestra un QR que ya dejó de servir.
 *
 * Las mesas que se piden viven aquí y no en su hoja: cerrarla con la respuesta en duda no lo olvida (T-4.134).
 * `alQuedar` avisa que ya están en la lista.
 */
export function useMesas(servicio: ServicioMesas, rid: string, alQuedar?: () => void) {
  // Dos listas (activas y bajas) para que las bajas nunca desplacen a las activas del tope de 500.
  const leerTodas = useCallback(
    async (signal?: AbortSignal) => {
      const [activas, bajas] = await Promise.all([
        servicio.listar(rid, { activa: true }, signal),
        servicio.listar(rid, { activa: false }, signal),
      ]);
      if (!Array.isArray(activas) || !Array.isArray(bajas)) throw new ErrorApi(200, 'RESPUESTA_INVALIDA', NO_CARGARON);
      return [...activas, ...bajas].sort(porNumero);
    },
    [servicio, rid],
  );
  const lista = useLista<Mesa>(leerTodas, rid, NO_CARGARON);
  const { setDatos } = lista;
  const turnos = useRef(new Map<string, number>());
  const [regenerando, setRegenerando] = useState<ReadonlySet<string>>(new Set());
  const [codigoNuevo, setCodigoNuevo] = useState<CodigoNuevo | null>(null);

  /**
   * Tras un 409 `MESA_INACTIVA`, un 409 o el 422 de tope la lista cambió en otro lado: se vuelve a leer sin tapar la pantalla.
   * `false` si no se pudo: la que ya se ve sigue ahí.
   */
  const recargar = useCallback(async () => {
    try {
      setDatos(await conPlazo(leerTodas));
      return true;
    } catch {
      return false;
    }
  }, [leerTodas, setDatos]);

  const [falloAlCrear, setFalloAlCrear] = useState<ErrorApi | null>(null);
  const [avisoDeCreadas, setAvisoDeCreadas] = useState<string | null>(null);
  const alta = useCrearUnaVez<PedidoDeMesas, Mesa[]>({
    lugar: lugarDeMesas(rid),
    async mandar(pedido, unaVez, signal) {
      const creadas = await servicio.crear(rid, pedido, signal, unaVez);
      if (!Array.isArray(creadas)) throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'La respuesta llegó incompleta.');
      return creadas;
    },
    recordar: (pedido) => pedido,
    recuperar: recuperarPedido,
    aclara: aclaraLasMesas,
    ids: (creadas) => creadas.map((m) => m.id),
    async releer(ids, signal) {
      if (lista.estado.tipo !== 'listo') return null; // la que viene en camino es de antes y la pisaría
      const todas = await leerTodas(signal);
      setDatos(todas);
      return lasDe(todas, ids);
    },
    alCrear(creadas, { repetida, hubo, cambio }) {
      // Pudieron llegar ya con una lectura de la lista: cada una sale una sola vez.
      const nuevas = new Set(creadas.map((m) => m.id));
      setDatos((previas) => [...previas.filter((m) => !nuevas.has(m.id)), ...creadas].sort(porNumero));
      // Sin duda de por medio no hay nada que contar, aunque el navegador haya reenviado la petición por su cuenta.
      setAvisoDeCreadas(hubo && repetida ? yaEstaban(creadas) : hubo || cambio ? yaQuedaron(creadas) : null);
      alQuedar?.();
    },
    alNegar(error) {
      // El tope lo cuenta el servidor: si dice que no caben, la lista que se ve estaba vieja.
      if (error.estado === 409 || tipoDeError(error) === 'limite_de_mesas') void recargar();
      setFalloAlCrear(error);
    },
    async alQuitarLaDuda(porque, datos) {
      // Se le manda a buscarlas en la lista: tiene que ser la de ahora.
      const leida = await recargar();
      if (porque === 'caduco' && !leida) {
        setFalloAlCrear(new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', NO_CARGARON));
        return false;
      }
      setFalloAlCrear(new ErrorApi(ESTADO_SIN_RED, 'SIN_LA_DUDA', sinLaDuda(porque, datos)));
      return true;
    },
  });
  const { ponerseAlDia } = alta;
  const cargada = lista.estado.tipo === 'listo';
  useEffect(() => {
    if (cargada) ponerseAlDia();
  }, [cargada, ponerseAlDia]);
  const pedir = (pedido: PedidoDeMesas) => {
    setFalloAlCrear(null);
    setAvisoDeCreadas(null);
    void alta.crear(pedido);
  };

  const regenerar = useCallback(
    async (id: string): Promise<Mesa | null> => {
      const turno = (turnos.current.get(id) ?? 0) + 1;
      turnos.current.set(id, turno);
      setRegenerando((previas) => new Set(previas).add(id));
      setCodigoNuevo((actual) => (actual?.mesaId === id ? null : actual));
      const vigente = () => turnos.current.get(id) === turno;
      try {
        const mesa = await servicio.regenerar(id);
        if (!vigente()) return null; // otra regeneración de esta mesa salió después: manda la suya
        setDatos((previas) => previas.map((m) => (m.id === id ? mesa : m)));
        setCodigoNuevo({ mesaId: id, numero: mesa.numero, url: mesa.url_publica });
        return mesa;
      } finally {
        if (vigente()) {
          setRegenerando((previas) => {
            const siguientes = new Set(previas);
            siguientes.delete(id);
            return siguientes;
          });
        }
      }
    },
    [servicio, setDatos],
  );

  return {
    estado: lista.estado,
    mesas: lista.datos,
    reintentar: lista.reintentar,
    recargar,
    regenerando,
    codigoNuevo,
    descartarCodigoNuevo: () => setCodigoNuevo(null),
    alta: { ...alta, crear: pedir },
    falloAlCrear,
    descartarFalloAlCrear: () => setFalloAlCrear(null),
    avisoDeCreadas,
    descartarAvisoDeCreadas: () => setAvisoDeCreadas(null),
    regenerar,
  };
}

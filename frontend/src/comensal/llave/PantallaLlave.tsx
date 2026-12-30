import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Boton } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { almacenArmadoLocal, type AlmacenArmado } from '../armado/almacenArmado';
import { conNotaLarga, ordenParaSubir } from '../armado/servicioArmado';
import { useCambio } from '../entrada/cambio';
import { NO_SE_HIZO, useSinToquesTrasCambiar } from '../entrada/CambioDeMesa';
import { crearClaveDeIntento } from '../entrada/claveDeIntento';
import { dondeEstoy } from '../entrada/dondeEstoy';
import { claseDeError, detallesDeRechazo, esTransitorio, type ClaseError, type DetallesRechazo } from '../entrada/errores';
import estilosEntrada from '../entrada/Entrada.module.css';
import { espejoLocal as espejo } from '../entrada/espejo';
import { conLaMesaQueSeVe, DE_LA_ORDEN, type EnDuda } from '../entrada/mesaQueSeVe';
import { useOtraPestana } from '../entrada/otraPestana';
import { PantallaError } from '../entrada/PantallaError';
import { PantallaOtraMesa } from '../entrada/PantallaOtraMesa';
import { servicioEntradaReal } from '../entrada/PantallaEntrada';
import type { DatosUnirse, EntrarRespuesta, ServicioEntrada } from '../entrada/servicio';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';
import type { Analitica } from '../analitica/cola';
import { AlUnirse, useAlUnirse } from '../textos/AlUnirse';
import { usePedirTextos } from '../textos/servicioTextos';
import { servicioOrdenReal, type ServicioOrden } from '../orden/servicioOrden';
import { leerLlaveDelEnlace, soltarLlaveDelEnlace } from './enlace';
import { MENSAJES_UNIRSE } from './HojaUnirme';

export interface PropsPantallaLlave {
  servicio?: ServicioEntrada;
  almacenArmado?: AlmacenArmado;
  /** «Llamar a mi mesero» desde «ya estás en la mesa N»; por omisión, el real. */
  servicioOrden?: ServicioOrden;
  analitica?: Analitica;
}

type Fallo = { clase: ClaseError; detalles: DetallesRechazo };

/**
 * `/m/llave#<secreto>` (AC-42.6, AC-42.9): quien apuntó la cámara al QR de una llave llega aquí. El secreto se lee del
 * fragmento **una vez**, se borra de la barra antes de pintar nada (AC-42.11) y se queda sólo en la memoria de la página.
 * Se une con un toque —lo armado antes sube con la persona— y sigue en `/m/mesa`, que lee su mesa con el pase. Una llave
 * que ya no vale, o una dirección sin secreto, dicen lo mismo: «Esta entrada ya no vale».
 */
export function PantallaLlave({ servicio = servicioEntradaReal, almacenArmado = almacenArmadoLocal, servicioOrden = servicioOrdenReal, analitica }: PropsPantallaLlave) {
  // Antes de pintar: el secreto sale de la barra en el primer render.
  const [secreto] = useState(() => leerLlaveDelEnlace());
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const titulo = useFocoEnTitulo();
  const [enCurso, setEnCurso] = useState(false);
  const [fallo, setFallo] = useState<Fallo | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [claveUnirse] = useState(crearClaveDeIntento);
  const yaEnviando = useRef(false);
  usePedirTextos(secreto !== null); // aquí no hay menú que esperar; sin llave no hay a qué unirse
  const alTocar = useAlUnirse();
  /** Lo que se mandó al tocar «Unirme»: «Cambiarme a esta mesa» lo repite. Lleva el secreto: sólo en memoria. */
  const ultimaEntrada = useRef<DatosUnirse | null>(null);

  /** Ya está en la mesa: lo armado subió y se sigue en `/m/mesa`, que la lee con el pase. */
  const yaEnLaMesa = (r: EntrarRespuesta) => {
    const armado = almacenArmado.leerCualquiera();
    const faltaron = (r.no_subieron ?? []).map((id) => armado?.items.find((i) => i.platillo_id === id)?.nombre).filter((n): n is string => Boolean(n));
    const notaLarga = conNotaLarga(armado, almacenArmado.notasDeCualquiera());
    almacenArmado.limpiar();
    navigate('/m/mesa', { replace: true, state: { entrada: r, noSubieron: faltaron, notaLarga } });
  };
  /** «Ya estás en la mesa N»: la sesión de la que habla (AC-34.7). Con ella sale lo que se toque ahí. */
  const seVe = fallo?.clase === 'ya_en_otra_mesa' ? fallo.detalles.sesion : null;
  const [enDuda] = useState<EnDuda>(() => new Map());
  const [noSeHizo, setNoSeHizo] = useState(false);
  /** Cuántas veces cambió sola la pantalla: durante un momento no responde a un toque que iba a la de antes. */
  const [cambiadas, setCambiadas] = useState(0);
  useSinToquesTrasCambiar(cambiadas > 0 ? String(cambiadas) : null);
  /** Ya no está en la que se dice. En cuál está lo contesta «Unirme», con sus botones: hasta ese toque no se mueve a nadie. */
  const yaNoEsEsa = useCallback((sinHacer: boolean) => {
    setFallo(null);
    setAviso(sinHacer ? NO_SE_HIZO : null);
    setNoSeHizo(false);
    setCambiadas((n) => n + 1);
  }, []);
  const ordenDeLaMesa = useMemo(() => conLaMesaQueSeVe(servicioOrden, DE_LA_ORDEN, seVe, enDuda, (c) => yaNoEsEsa(c.noSeHizo)), [servicioOrden, seVe, enDuda, yaNoEsEsa]);
  const alFallar = (error: unknown) => {
    const clase = claseDeError(error);
    if (clase === 'ya_en_otra_mesa' || clase === 'llave_vencida' || clase === 'llena' || clase === 'mesa_cerrando' || clase === 'cerrada' || clase === 'mesa_invalida') {
      setFallo({ clase, detalles: detallesDeRechazo(error) });
    } else {
      setFallo(null);
      setAviso((MENSAJES_UNIRSE as Record<string, string>)[clase] ?? MENSAJES_UNIRSE.generico);
    }
  };
  const cambio = useCambio({
    servicio,
    entrada: () => ultimaEntrada.current ?? { llave: secreto ?? undefined, minutosMenu: 0, orden: [] },
    veia: () => seVe,
    alEstarEnOtra: (c) => {
      setNoSeHizo(c.noSeHizo);
      setCambiadas((n) => n + 1);
    },
    alEntrar: yaEnLaMesa,
    alCaminoNormal: alFallar,
  });
  /** Una sola vez por cada quien: si el servidor sigue diciendo ésta, lo guardado es lo viejo (`useEntrada`). */
  const preguntadoPor = useRef<string | null>(null);
  useOtraPestana(seVe, espejo, ({ miembro }) => {
    if (miembro === preguntadoPor.current || cambio.sinContestar()) return;
    preguntadoPor.current = miembro;
    yaNoEsEsa(noSeHizo); // lo que todavía no se leyó pasa a la pantalla nueva
  });

  useEffect(() => {
    // También el estado del enrutador pierde el fragmento (el navegador ya lo perdió en `leerLlaveDelEnlace`).
    navigate({ pathname, search }, { replace: true });
    return () => {
      // Se decide después del desmontaje: un montaje inmediato (StrictMode) conserva el secreto en su estado.
      setTimeout(soltarLlaveDelEnlace, 0);
    };
    // Sólo al montar: la dirección que se limpia es la de entonces.
  }, []);

  if (secreto === null) return <PantallaError clase="llave_vencida" onReintentar={() => undefined} />;
  if (fallo?.clase === 'llave_vencida') return <PantallaError clase="llave_vencida" onReintentar={() => undefined} />;
  if (fallo && fallo.clase !== 'ya_en_otra_mesa' && fallo.clase !== 'generico' && fallo.clase !== 'sin_conexion' && fallo.clase !== 'limite') {
    return <PantallaError clase={fallo.clase} restaurante={fallo.detalles.restauranteNombre} detalles={fallo.detalles} onReintentar={() => setFallo(null)} />;
  }

  const unirse = async () => {
    if (yaEnviando.current) return;
    yaEnviando.current = true;
    setEnCurso(true);
    setAviso(null);
    const orden = ordenParaSubir(almacenArmado.leerCualquiera(), almacenArmado.notasDeCualquiera());
    const datos: DatosUnirse = { llave: secreto, minutosMenu: almacenArmado.minutosVistos(), orden };
    ultimaEntrada.current = datos;
    try {
      const r = await servicio.unirse(datos, claveUnirse.para(`l:${secreto}:${JSON.stringify(orden)}`));
      claveUnirse.soltar();
      yaEnLaMesa(r);
    } catch (error) {
      if (!esTransitorio(error)) claveUnirse.soltar();
      alFallar(error);
    } finally {
      yaEnviando.current = false;
      setEnCurso(false);
    }
  };

  if (fallo?.clase === 'ya_en_otra_mesa') {
    return (
      <PantallaOtraMesa
        restaurante={fallo.detalles.restauranteNombre}
        detalles={fallo.detalles}
        cambiarse={cambio.cambiarse}
        servicioOrden={ordenDeLaMesa}
        noSeHizo={noSeHizo}
        callarNoSeHizo={() => setNoSeHizo(false)}
        analitica={analitica}
        // La mesa de antes ya se cerró: la llave sigue en memoria y con ella entra directo, como cualquiera.
        onVolverAEntrar={() => {
          setFallo(null);
          void unirse();
        }}
        onVerMiMesa={async () => {
          const r = await dondeEstoy(servicio, null);
          if (r.donde === 'sin_respuesta') return 'sin_respuesta';
          // El QR de una llave no dice de qué mesa es: si el pase ya no abre la de antes, hay que escanear la mesa.
          const deAntes = espejo.leer()?.sesion;
          return r.donde === 'otra' && (!deAntes || deAntes === r.sesion) ? 'otra' : 'escanea';
        }}
        onSeguir={() => navigate('/m/mesa', { state: { restaurante: fallo.detalles.restauranteSlug ? { nombre: fallo.detalles.restauranteNombre ?? '', slug: fallo.detalles.restauranteSlug } : null } })}
      />
    );
  }

  return (
    <Pantalla>
      <div className={`${e.centrado} ${estilosEntrada.caja}`}>
        <div className={e.ilustracion} aria-hidden="true">
          ✓
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilosEntrada.titulo}`}>
          Te dieron entrada a una mesa
        </h1>
        <p className={e.texto}>Toca para sumarte. Lo que armaste en el menú sube contigo.</p>
        <AlUnirse analitica={analitica} nivel={2}>
          <Boton ancho cargando={enCurso} onClick={() => alTocar() && void unirse()}>
            Unirme a la mesa
          </Boton>
          {aviso && (
            <p className={estilosEntrada.error} role="alert">
              {aviso}
            </p>
          )}
        </AlUnirse>
      </div>
    </Pantalla>
  );
}

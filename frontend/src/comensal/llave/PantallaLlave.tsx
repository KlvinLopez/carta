import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Boton } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { almacenArmadoLocal, type AlmacenArmado } from '../armado/almacenArmado';
import { ordenParaSubir } from '../armado/servicioArmado';
import { crearClaveDeIntento } from '../entrada/claveDeIntento';
import { claseDeError, detallesDeRechazo, type ClaseError, type DetallesRechazo } from '../entrada/errores';
import estilosEntrada from '../entrada/Entrada.module.css';
import { PantallaError } from '../entrada/PantallaError';
import { PantallaOtraMesa } from '../entrada/PantallaOtraMesa';
import { servicioEntradaReal } from '../entrada/PantallaEntrada';
import type { ServicioEntrada } from '../entrada/servicio';
import { useFocoEnTitulo } from '../entrada/useFocoEnTitulo';
import { leerLlaveDelEnlace, soltarLlaveDelEnlace } from './enlace';
import { MENSAJES_UNIRSE } from './HojaUnirme';

export interface PropsPantallaLlave {
  servicio?: ServicioEntrada;
  almacenArmado?: AlmacenArmado;
}

type Fallo = { clase: ClaseError; detalles: DetallesRechazo };

/**
 * `/m/llave#<secreto>` (AC-42.6, AC-42.9): quien apuntó la cámara al QR de una llave llega aquí. El secreto se lee del
 * fragmento **una vez**, se borra de la barra antes de pintar nada (AC-42.11) y se queda sólo en la memoria de la página.
 * Se une con un toque —lo armado antes sube con la persona— y sigue en `/m/mesa`, que lee su mesa con el pase. Una llave
 * que ya no vale, o una dirección sin secreto, dicen lo mismo: «Esta entrada ya no vale».
 */
export function PantallaLlave({ servicio = servicioEntradaReal, almacenArmado = almacenArmadoLocal }: PropsPantallaLlave) {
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
    const armado = almacenArmado.leerCualquiera();
    const orden = ordenParaSubir(armado);
    try {
      const clave = claveUnirse.para(`l:${secreto}:${JSON.stringify(orden)}`);
      const r = await servicio.unirse({ llave: secreto, minutosMenu: almacenArmado.minutosVistos(), orden }, clave);
      claveUnirse.soltar();
      const faltaron = (r.no_subieron ?? []).map((id) => armado?.items.find((i) => i.platillo_id === id)?.nombre).filter((n): n is string => Boolean(n));
      almacenArmado.limpiar();
      navigate('/m/mesa', { replace: true, state: { entrada: r, noSubieron: faltaron } });
    } catch (error) {
      const clase = claseDeError(error);
      const transitorio = clase === 'sin_conexion' || clase === 'limite';
      if (!transitorio) claveUnirse.soltar();
      if (clase === 'ya_en_otra_mesa' || clase === 'llave_vencida' || clase === 'llena' || clase === 'mesa_cerrando' || clase === 'cerrada' || clase === 'mesa_invalida') {
        setFallo({ clase, detalles: detallesDeRechazo(error) });
      } else {
        setAviso((MENSAJES_UNIRSE as Record<string, string>)[clase] ?? MENSAJES_UNIRSE.generico);
      }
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
        onCambiarse={async () => {
          try {
            await servicio.salir();
          } catch (error) {
            const clase = claseDeError(error);
            if (clase !== 'cerrada' && clase !== 'fuera_de_la_mesa' && clase !== 'credencial') return { ok: false, motivo: clase === 'sin_conexion' || clase === 'limite' ? clase : 'generico' };
          }
          setFallo(null);
          void unirse();
          return { ok: true };
        }}
        onSeguir={() => navigate('/m/mesa', { state: { restaurante: fallo.detalles.restauranteSlug ? { nombre: fallo.detalles.restauranteNombre ?? '', slug: fallo.detalles.restauranteSlug } : null } })}
      />
    );
  }

  return (
    <Pantalla>
      <div className={e.centrado}>
        <div className={e.ilustracion} aria-hidden="true">
          ✓
        </div>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilosEntrada.titulo}`}>
          Te dieron entrada a una mesa
        </h1>
        <p className={e.texto}>Toca para sumarte. Lo que armaste en el menú sube contigo.</p>
        <Boton ancho cargando={enCurso} onClick={() => void unirse()}>
          Unirme a la mesa
        </Boton>
        {aviso && (
          <p className={estilosEntrada.error} role="alert">
            {aviso}
          </p>
        )}
      </div>
    </Pantalla>
  );
}

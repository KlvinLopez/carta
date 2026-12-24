import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Boton } from '../../compartido/componentes';
import { Cargando } from '../../compartido/pantalla/Cargando';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import PantallaAcceso from './PantallaAcceso';
import estilos from './PantallaAcceso.module.css';
import { mensajeDeAcceso, type CodigoErrorAcceso } from './proveedor';
import { useSesion } from './Sesion';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A dónde vuelve quien entra otra vez para dar de baja un restaurante. */
export const vueltaDelEnlace = (restauranteId: string) => `/admin/acceso?baja=${encodeURIComponent(restauranteId)}`;
const destinoDeLaBaja = (restauranteId: string) => `/admin/ajustes?baja=${restauranteId}`;

/**
 * `/admin/acceso`. Con `?baja=<id>` es la vuelta del enlace pedido desde la hoja de baja (AC-44.3), que se abre en
 * otra pestaña: con sesión, la persona vuelve a autenticarse; sin ella (otro navegador), entra como siempre. En los dos
 * casos aterriza en la hoja, y la baja sólo sale si la vuelve a pedir: aquí no se manda nada.
 */
export default function Acceso() {
  const { search } = useLocation();
  const { estado } = useSesion();
  // Se decide al llegar: la barra se limpia después, y entrar a mitad del camino no cambia de camino.
  const [baja] = useState(() => {
    const valor = new URLSearchParams(search).get('baja');
    return valor && ID.test(valor) ? valor : null;
  });
  const [conSesion, setConSesion] = useState<boolean | null>(null);
  if (baja && conSesion === null && estado.tipo !== 'cargando') setConSesion(estado.tipo === 'con-sesion');

  if (!baja) return <PantallaAcceso />;
  if (conSesion === null) return <Cargando texto="Preparando tu panel…" />;
  if (!conSesion) return <PantallaAcceso destino={destinoDeLaBaja(baja)} />;
  return <EntrarConEnlace destino={destinoDeLaBaja(baja)} />;
}

/** Con la sesión abierta: termina de entrar con el enlace y sigue en la hoja. */
function EntrarConEnlace({ destino }: { destino: string }) {
  const { proveedor, completarEnlaceOtraVez } = useSesion();
  const ubicacion = useLocation();
  const navegar = useNavigate();
  const [fallo, setFallo] = useState<string | null>(null);
  const hecho = useRef(false);

  useEffect(() => {
    if (!proveedor || hecho.current) return;
    hecho.current = true;
    const url = `${window.location.origin}${ubicacion.pathname}${ubicacion.search}${ubicacion.hash}`;
    void (async () => {
      try {
        if (!(await proveedor.esEnlace(url))) return navegar(destino, { replace: true });
        // El código es de un solo uso: fuera de la barra, así recargar no repite un fallo.
        navegar(ubicacion.pathname, { replace: true });
        await completarEnlaceOtraVez(url);
        navegar(destino, { replace: true, state: { entroOtraVez: true } });
      } catch (error) {
        setFallo(mensajeDeAcceso((error as { codigo?: CodigoErrorAcceso }).codigo ?? 'otro'));
      }
    })();
  }, [proveedor]);

  if (!fallo) return <Cargando texto="Terminando de entrar…" />;
  return (
    <Pantalla>
      <header className={e.encabezado}>
        <span className={e.marca}>Carta</span>
        <h1 className={e.titulo}>No pudimos entrar otra vez</h1>
      </header>
      <p className={`${estilos.aviso} ${estilos.error}`} role="alert">
        {fallo}
      </p>
      {/* No se afirma cómo está el restaurante: un enlace viejo puede abrirse con la baja ya dada. */}
      <p className={e.texto}>Sigues en tu panel. Abrir este enlace no cambió nada.</p>
      <Boton ancho onClick={() => navegar(destino, { replace: true })}>
        Volver a la baja
      </Boton>
    </Pantalla>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { HojaInferior, useEnfriamientoTrasCambio } from '../../compartido/componentes';
import { Boton, clasesBoton } from '../../compartido/componentes/Boton';
import { vueltaDelEnlace } from '../acceso/Acceso';
import { GOOGLE_TARDA, mensajeDeAcceso, type CodigoErrorAcceso } from '../acceso/proveedor';
import { useSesion } from '../acceso/Sesion';
import { Campo } from '../alta/Campo';
import { BotonDescargarCarta } from '../armazon/BotonDescargarCarta';
import { constaQueNo, crearServicioBaja, type Baja } from '../armazon/bajas';
import { useRestauranteActivo, type Restaurante } from '../armazon/RestauranteActivo';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import b from './Baja.module.css';
import { cuandoPodra, queHacerConLasMesas, reabiertoHacePoco, tituloDeMesas } from './textosBaja';

type Paso = 'revisando' | 'mesas' | 'confirmar' | 'entrar' | 'enviado';

/** Cuánto ignora «Dar de baja» los toques tras volver a aparecer [supuesto, el de validar un pago en T-4.31]. */
export const ENFRIAMIENTO_DE_LA_BAJA_MS = 600;

const codigoDe = (error: unknown) => (error as { codigo?: CodigoErrorAcceso }).codigo ?? 'otro';

/**
 * La hoja de la baja (AC-44.3 a .6). Nada se da de baja sin que la persona toque «Dar de baja» en ese momento: al
 * volver de entrar otra vez la hoja se retoma y la petición no se reenvía sola.
 */
export function HojaBaja({
  restaurante,
  entroOtraVez,
  onCerrar,
}: {
  restaurante: Restaurante;
  /** Se abre al volver del enlace del correo. */
  entroOtraVez: boolean;
  onCerrar: () => void;
}) {
  const { api, estado, googleListo, googleTarda, entrarOtraVezConGoogle, enviarEnlace } = useSesion();
  const { darDeBaja, vigilarBajas, comprobarBajas, sinConstar } = useRestauranteActivo();
  const servicio = useMemo(() => crearServicioBaja(api), [api]);
  const correo = estado.tipo === 'con-sesion' ? estado.usuario.correo : null;
  const { id: rid, nombre: deQuien } = restaurante;

  const [paso, setPaso] = useState<Paso>('revisando');
  const [mesas, setMesas] = useState<number[]>([]);
  const [nombre, setNombre] = useState('');
  const [errorNombre, setErrorNombre] = useState<string | null>(null);
  const [fallo, setFallo] = useState<string | null>(null);
  const [yaEntro, setYaEntro] = useState(entroOtraVez);
  const [enviando, setEnviando] = useState(false);
  const [entrando, setEntrando] = useState(false);
  const [mandando, setMandando] = useState(false);
  const ocupado = useRef(false);
  const contenido = useRef<HTMLDivElement>(null);
  const pasoAnterior = useRef<Paso>('revisando');
  // Al volver de entrar, el nombre sigue escrito: un toque que ya venía en camino no puede dar la baja.
  const recienVuelta = useEnfriamientoTrasCambio(paso === 'entrar', ENFRIAMIENTO_DE_LA_BAJA_MS);

  useEffect(() => {
    const control = new AbortController();
    const seguir = (abiertas: number[]) => {
      if (control.signal.aborted) return;
      setMesas(abiertas);
      setPaso(abiertas.length ? 'mesas' : 'confirmar');
    };
    // Sin la lista se enseña el campo: la última palabra la tiene el servidor.
    conPlazo((signal) => servicio.mesasAbiertas(rid, signal), control.signal).then(seguir, () => seguir([]));
    return () => control.abort();
  }, [servicio, rid]);

  // Al cambiar de paso, el foco al diálogo (el lector dice su título) y la hoja desde arriba.
  useEffect(() => {
    const anterior = pasoAnterior.current;
    pasoAnterior.current = paso;
    if (anterior === paso || anterior === 'revisando') return;
    contenido.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
    const deslizable = contenido.current?.parentElement;
    if (deslizable) deslizable.scrollTop = 0;
  }, [paso]);

  const ir = (nuevo: Paso) => {
    setFallo(null);
    setPaso(nuevo);
  };

  async function enviar() {
    if (ocupado.current || recienVuelta() || !nombre.trim()) return;
    ocupado.current = true;
    setEnviando(true);
    setFallo(null);
    setErrorNombre(null);
    setYaEntro(false);
    let hecha: Baja | null = null;
    const pedidaEn = Date.now();
    try {
      hecha = await conPlazo((signal) => servicio.darDeBaja(rid, nombre, signal));
    } catch (error) {
      hecha = await resolverFallo(error, pedidaEn);
    }
    ocupado.current = false;
    if (hecha) return darDeBaja(hecha); // esta hoja desaparece con el restaurante
    setEnviando(false);
  }

  /** La baja, si al releer resulta que sí quedó. */
  async function resolverFallo(error: unknown, pedidaEn: number): Promise<Baja | null> {
    if (constaQueNo(error)) {
      const abiertas = error.detalles['mesas'];
      if (error.codigo === 'ENTRA_OTRA_VEZ') ir('entrar');
      else if (error.codigo === 'MESAS_ABIERTAS' && Array.isArray(abiertas) && abiertas.length) {
        setMesas(abiertas as number[]);
        ir('mesas');
      } else if (error.codigo === 'NOMBRE_NO_COINCIDE') setErrorNombre(error.message);
      else if (error.codigo === 'REABIERTO_HACE_POCO') {
        setFallo(reabiertoHacePoco(cuandoPodra(error.detalles['puede_desde'], restaurante.horario?.zona_horaria)));
      } else setFallo(mensajeDe(error, 'No pudimos dar de baja tu restaurante. Inténtalo de nuevo.'));
      return null;
    }
    // Sin respuesta quizá sí quedó: se lee lo que consta antes de decir nada.
    try {
      const bajas = await conPlazo((signal) => servicio.bajas(signal));
      const quedo = bajas.find((x) => x.restaurante_id === rid);
      if (quedo) return quedo;
      setFallo(
        `No recibimos respuesta. Por ahora ${deQuien} sigue funcionando. Si tocas «Dar de baja» otra vez, no pasa dos veces.`,
      );
    } catch {
      setFallo(`No sabemos si ${deQuien} se dio de baja. Revisa tu conexión y toca «Dar de baja» otra vez: no pasa dos veces.`);
    }
    vigilarBajas(rid, pedidaEn); // el servidor todavía puede confirmarla
    return null;
  }

  async function conGoogle() {
    setFallo(null);
    setEntrando(true);
    try {
      await entrarOtraVezConGoogle(); // sin nada antes: la ventana sólo abre dentro del toque
      setYaEntro(true);
      ir('confirmar');
    } catch (error) {
      const codigo = codigoDe(error);
      setFallo(
        codigo === 'otra-cuenta' && correo
          ? `Esa no es la cuenta de este panel. Entra con ${correo} o pide el enlace a ese correo.`
          : codigo === 'cancelado'
            ? 'Cerraste la ventana de Google antes de entrar. No cambió nada.'
            : mensajeDeAcceso(codigo),
      );
    }
    setEntrando(false);
  }

  async function conEnlace() {
    if (!correo) return;
    setFallo(null);
    setMandando(true);
    try {
      await enviarEnlace(correo, vueltaDelEnlace(rid));
      vigilarBajas(rid); // la baja quizá se confirme en la pestaña del enlace
      ir('enviado');
    } catch (error) {
      setFallo(mensajeDeAcceso(codigoDe(error)));
    }
    setMandando(false);
  }

  const cerrar = () => {
    if (ocupado.current) return;
    comprobarBajas();
    onCerrar();
  };
  const dejarlo = (
    <Boton variante="fantasma" ancho onClick={cerrar} disabled={enviando}>
      {sinConstar(rid) ? 'Cerrar' : 'No, dejarlo abierto'}
    </Boton>
  );
  const enEntrar = paso === 'entrar' || paso === 'enviado';

  return (
    <HojaInferior abierta onCerrar={cerrar} titulo={enEntrar ? 'Entra otra vez' : `Dar de baja ${deQuien}`} tituloRecortado>
      <div ref={contenido} className={b.hoja}>
        {!enEntrar && (
          <>
            {yaEntro && paso !== 'mesas' && (
              <p className={c.exito} role="status">
                Listo, ya entraste otra vez. Todavía no se ha dado de baja nada.
              </p>
            )}
            <div className={b.quePasa}>
              <p className={b.principal}>Se apaga hoy: tu menú, tus QR, tu personal y los pedidos.</p>
              <p className={b.texto}>
                Tus datos quedan guardados, sin usarse. El PDF de tu carta se borra solo, a los 90 días como mucho; de lo demás te avisaremos antes de borrarlo.
              </p>
            </div>
            <div className={b.descarga}>
              <BotonDescargarCarta pedir={(signal) => servicio.cartaDeRestaurante(rid, signal)} />
              <p className={b.nota}>Archivo CSV que abre en Excel. Sin fotos ni ventas.</p>
            </div>
          </>
        )}

        {paso === 'revisando' && (
          <div className={b.botones}>
            <p className={b.nota} role="status">
              Revisando tus mesas…
            </p>
            {dejarlo}
          </div>
        )}

        {paso === 'mesas' && (
          <div className={b.confirmar}>
            <div className={b.avisoMesa} role="alert">
              <p className={b.avisoTitulo}>{tituloDeMesas(mesas)}</p>
              <p className={b.texto}>{queHacerConLasMesas(mesas)}</p>
            </div>
            <div className={b.botones}>
              <Link to="/admin/pedidos" className={clasesBoton({ ancho: true, className: b.plano })}>
                Ir a Pedidos
              </Link>
              {dejarlo}
            </div>
          </div>
        )}

        {paso === 'confirmar' && (
          // Enter o «Ir» del teclado no mandan nada: la baja sale sólo al tocar el botón.
          <form className={b.confirmar} onSubmit={(ev) => ev.preventDefault()} noValidate>
            <Campo
              etiqueta={`Para confirmar, escribe el nombre: ${deQuien}`}
              value={nombre}
              maxLength={400}
              autoComplete="off"
              error={errorNombre}
              onChange={(ev) => {
                setNombre(ev.target.value);
                setErrorNombre(null);
              }}
            />
            {fallo && (
              <p className={c.error} role="alert">
                {fallo}
              </p>
            )}
            <div className={b.botones}>
              <Boton ancho disabled={!nombre.trim()} cargando={enviando} conservarFoco onClick={() => void enviar()}>
                Dar de baja
              </Boton>
              {dejarlo}
            </div>
          </form>
        )}

        {paso === 'entrar' && (
          <>
            <p className={b.texto}>
              Por seguridad, antes de dar de baja {deQuien} entra otra vez con tu cuenta. Sigues en tu panel y todavía no ha
              cambiado nada.
            </p>
            {googleTarda && correo && (
              <p className={b.texto} role="status">
                {GOOGLE_TARDA}
              </p>
            )}
            {fallo && (
              <p className={c.error} role="alert">
                {fallo}
              </p>
            )}
            <div className={b.botones}>
              <Boton ancho className={b.plano} cargando={entrando || !googleListo} conservarFoco onClick={() => void conGoogle()}>
                Entrar con Google
              </Boton>
              {correo && (
                <Boton variante="secundario" ancho cargando={mandando} conservarFoco onClick={() => void conEnlace()}>
                  Enviarme un enlace al correo
                </Boton>
              )}
              <Boton variante="fantasma" ancho onClick={cerrar}>
                Ahora no
              </Boton>
            </div>
          </>
        )}

        {paso === 'enviado' && (
          <>
            <p className={b.texto} role="status">
              Te mandamos un enlace a {correo}. Ábrelo en este navegador: ahí sigues con la baja. Todavía no ha cambiado nada.
            </p>
            <Boton variante="secundario" ancho onClick={cerrar}>
              Entendido
            </Boton>
          </>
        )}
      </div>
    </HojaInferior>
  );
}

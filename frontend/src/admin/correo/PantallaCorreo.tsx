import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { Cargando } from '../../compartido/pantalla/Cargando';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import g from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import c from './Correo.module.css';
import { leerPaseDelEnlace } from './enlace';
import { crearServicioEnlace, type ServicioEnlace } from './servicio';

type Fase =
  | { tipo: 'abriendo' }
  | { tipo: 'sin-enlace' }
  | { tipo: 'no-abrio'; mensaje: string }
  | { tipo: 'pregunta'; restaurante: string }
  | { tipo: 'no-sirve'; puedeDecirQueNo: boolean }
  | { tipo: 'si'; restaurante: string }
  | { tipo: 'no' };

/** Un botón que aparece donde se acaba de tocar otro no responde a un toque pegado [supuesto, como en `HojaValidarPago`]. */
const TOQUE_PEGADO_MS = 600;
const SIN_SABER = 'No sabemos si quedó guardado. Toca otra vez.';
const SI_LOS_ESPERABAS = 'Si esperabas los avisos, abre el último correo de Carta o pide que te manden otro.';

/**
 * La página que abre quien recibe el correo de un restaurante (AC-45.3 a AC-45.5). **Abrirla no cambia nada:** sólo pregunta
 * qué restaurante es; se decide al tocar un botón. Repetir cualquiera de los dos no hace daño.
 */
export default function PantallaCorreo({ inicial, servicio: dado }: { inicial: string | null; servicio?: ServicioEnlace }) {
  const [servicio] = useState(() => dado ?? crearServicioEnlace());
  const [pase, setPase] = useState(inicial);
  const [fase, setFase] = useState<Fase>(inicial ? { tipo: 'abriendo' } : { tipo: 'sin-enlace' });
  const [vuelta, setVuelta] = useState(0);
  const [enviando, setEnviando] = useState<'si' | 'no' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const cambioEn = useRef(0);

  const pasar = useCallback((nueva: Fase) => {
    cambioEn.current = Date.now();
    setError(null);
    setFase(nueva);
  }, []);

  // Otro enlace abierto en esta misma pestaña: el navegador no recarga la página, sólo cambia el fragmento.
  useEffect(() => {
    const otro = () => {
      const nuevo = leerPaseDelEnlace();
      if (nuevo) {
        setPase(nuevo);
        setVuelta((n) => n + 1);
      }
    };
    window.addEventListener('hashchange', otro);
    return () => window.removeEventListener('hashchange', otro);
  }, []);

  useEffect(() => {
    if (!pase) return;
    const control = new AbortController();
    pasar({ tipo: 'abriendo' });
    conPlazo((signal) => servicio.ver(pase, signal), control.signal).then(
      ({ restaurante }) => {
        if (!control.signal.aborted) pasar(restaurante ? { tipo: 'pregunta', restaurante } : { tipo: 'no-sirve', puedeDecirQueNo: true });
      },
      (fallo: unknown) => {
        if (control.signal.aborted) return;
        if (fallo instanceof ErrorApi && (fallo.estado === 404 || fallo.estado === 422)) pasar({ tipo: 'no-sirve', puedeDecirQueNo: false });
        else pasar({ tipo: 'no-abrio', mensaje: mensajeDe(fallo, 'Inténtalo de nuevo en un momento.') });
      },
    );
    return () => control.abort();
  }, [pase, vuelta, servicio, pasar]);

  // El foco al título anuncia cada cambio; al abrir no hay nada que quitarle a nadie.
  useEffect(() => titulo.current?.focus(), [fase]);

  async function contestar(que: 'si' | 'no') {
    if (!pase || enviando || Date.now() - cambioEn.current < TOQUE_PEGADO_MS) return;
    setEnviando(que);
    setError(null);
    try {
      await conPlazo((signal) => (que === 'si' ? servicio.aceptar(pase, signal) : servicio.rechazar(pase, signal)));
      pasar(que === 'si' ? { tipo: 'si', restaurante: fase.tipo === 'pregunta' ? fase.restaurante : '' } : { tipo: 'no' });
    } catch (fallo) {
      const estado = fallo instanceof ErrorApi ? fallo.estado : 0;
      if (estado === 409) pasar({ tipo: 'no-sirve', puedeDecirQueNo: true });
      else if (estado === 404) pasar({ tipo: 'no-sirve', puedeDecirQueNo: false });
      // Con un 429 o un 503 el servidor dice que no hizo nada; sin respuesta, o con otro 5xx, no se sabe.
      else setError(estado === 429 || estado === 503 ? mensajeDe(fallo, SIN_SABER) : SIN_SABER);
    } finally {
      setEnviando(null);
    }
  }

  if (fase.tipo === 'abriendo') return <Cargando texto="Abriendo tu enlace…" />;

  const noEsParaMi = (
    <Boton variante="secundario" ancho conservarFoco cargando={enviando === 'no'} onClick={() => void contestar('no')}>
      No es para mí
    </Boton>
  );
  const pintar = (encabezado: string, parrafos: string[], acciones?: ReactNode) => (
    <Pantalla className={c.pagina}>
      <p className={e.marca}>Carta</p>
      <div className={c.tarjeta}>
        <h1 ref={titulo} tabIndex={-1} className={c.titulo}>
          {encabezado}
        </h1>
        {parrafos.map((p) => (
          <p key={p} className={c.texto}>
            {p}
          </p>
        ))}
        {error && (
          <p className={g.error} role="alert">
            {error}
          </p>
        )}
        {acciones && <div className={c.acciones}>{acciones}</div>}
      </div>
    </Pantalla>
  );

  switch (fase.tipo) {
    case 'pregunta':
      return pintar(
        '¿Te avisamos aquí?',
        [`El restaurante ${fase.restaurante} quiere que sus avisos lleguen a este correo.`, 'Son del servicio, como una comanda que nadie ha atendido.'],
        <>
          <Boton ancho conservarFoco cargando={enviando === 'si'} onClick={() => void contestar('si')}>
            Sí, avísenme aquí
          </Boton>
          {noEsParaMi}
        </>,
      );
    case 'si':
      return pintar('Listo', [`A este correo van a llegar los avisos de ${fase.restaurante}.`, 'Ya puedes cerrar esta página.']);
    case 'no':
      return pintar('Entendido', ['A este correo no te escribimos por ese restaurante en 90 días.', 'Ya puedes cerrar esta página.']);
    case 'no-sirve':
      return pintar(
        'Este enlace ya no sirve',
        fase.puedeDecirQueNo
          ? [SI_LOS_ESPERABAS, 'Si no los esperabas, dínoslo y no te escribimos.']
          : [SI_LOS_ESPERABAS],
        fase.puedeDecirQueNo ? noEsParaMi : undefined,
      );
    case 'sin-enlace':
      return pintar('Abre otra vez el enlace', ['Búscalo en tu correo y tócalo de nuevo.']);
    case 'no-abrio':
      return pintar('No pudimos abrir tu enlace', [fase.mensaje], <Boton ancho onClick={() => setVuelta((n) => n + 1)}>Volver a intentar</Boton>);
  }
}

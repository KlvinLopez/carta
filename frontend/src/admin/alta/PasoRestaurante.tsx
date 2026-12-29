import { useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { Trozos } from '../../compartido/textos/TextoLegal';
import { PARA_QUE_EL_CORREO, problemaDelCorreo, problemaDelTelefono, QUIEN_LOS_VE, TOPES_AJUSTES } from '../ajustes/servicio';
import { errorDeCampo, largoEnPuntos } from '../gestion/mensajes';
import { useToquePegado } from '../menu/useToquePegado';
import { AvisoDelDueno } from '../textos/AvisoDelDueno';
import estilosTextos from '../textos/Textos.module.css';
import { TERMINOS_CAMBIARON, useTerminosVistos } from '../textos/useTerminosVistos';
import { useTextosAlCrear } from '../textos/useTextosAlCrear';
import c from './Alta.module.css';
import { Campo } from './Campo';
import type { ServicioAlta } from './servicio';
import { TOPES, type Restaurante } from './tipos';

function logoValido(texto: string): boolean {
  try {
    const url = new URL(texto);
    return url.protocol === 'https:' && texto.length <= 500;
  } catch {
    return false;
  }
}

const SIN_LOS_DE_AHORA =
  'Los términos cambiaron y no pudimos traer los de ahora. Puedes continuar sin aceptar nada: te los pedimos después, en tu panel.';

/**
 * Paso 1 · Tu restaurante: nombre; el domicilio y el teléfono que ven sus comensales (T-4.110, AC-48.11); y, si los
 * tiene, el correo de los avisos (T-4.29) y el enlace a su logo. Sólo el nombre es obligatorio para seguir.
 *
 * Con los textos legales a la mano (T-4.117) el botón dice «Acepto y sigo», y **sólo ese botón acepta y crea**: ni Intro ni
 * «Ir» en un campo. Se manda la versión que estaba en pantalla. Sin ellos dice «Continuar» y crea sin aceptar nada, como
 * siempre: se piden después en el panel.
 */
export default function PasoRestaurante({
  servicio,
  alCrear,
}: {
  servicio: ServicioAlta;
  alCrear: (restaurante: Restaurante) => void;
}) {
  const [nombre, setNombre] = useState('');
  const [domicilio, setDomicilio] = useState('');
  const [telefono, setTelefono] = useState('');
  const [correo, setCorreo] = useState('');
  const [logo, setLogo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [errorNombre, setErrorNombre] = useState<string | null>(null);
  const [errorDomicilio, setErrorDomicilio] = useState<string | null>(null);
  const [errorTelefono, setErrorTelefono] = useState<string | null>(null);
  const [errorCorreo, setErrorCorreo] = useState<string | null>(null);
  const [errorLogo, setErrorLogo] = useState<string | null>(null);
  const [errorEnvio, setErrorEnvio] = useState<string | null>(null);
  const { textos, traerLosDeAhora } = useTextosAlCrear(enviando);
  // Leyó los de antes y volvió a cargar la pantalla: la frase es la misma.
  const { cambiaron, alTocar } = useTerminosVistos(textos?.version ?? null);
  const aviso = errorEnvio ?? (cambiaron ? TERMINOS_CAMBIARON : null);
  const pegado = useToquePegado(textos ? `terminos/${textos.version}` : 'continuar');
  const enCurso = useRef(false);

  // La frase entra encima del botón: si ya se veía, se queda donde estaba. Durante el render la página es la de antes.
  const refBoton = useRef<HTMLDivElement>(null);
  const antes = refBoton.current?.getBoundingClientRect();
  useLayoutEffect(() => {
    if (!antes || antes.bottom <= 0 || antes.top >= window.innerHeight) return;
    const movido = refBoton.current!.getBoundingClientRect().top - antes.top;
    if (movido !== 0) window.scrollBy(0, movido);
  }, [textos]);

  /** Lo que acaba de aparecer o de cambiar no atiende un toque pegado: nadie lo ha leído. */
  function frenarToquePegado(evento: MouseEvent) {
    if (!pegado()) return;
    evento.preventDefault();
    evento.stopPropagation();
  }

  /** `acepta`, la versión de los términos que estaba en pantalla al tocar; sin ella no se acepta nada. */
  async function crear(acepta?: number) {
    if (enCurso.current) return;
    const nombreLimpio = nombre.trim();
    const domicilioLimpio = domicilio.trim();
    const telefonoLimpio = telefono.trim();
    const logoLimpio = logo.trim();
    const malNombre = nombreLimpio ? null : 'Escribe el nombre de tu restaurante.';
    const malDomicilio =
      largoEnPuntos(domicilioLimpio) > TOPES_AJUSTES.direccion ? `Admite hasta ${TOPES_AJUSTES.direccion} caracteres.` : null;
    const malTelefono =
      largoEnPuntos(telefonoLimpio) > TOPES_AJUSTES.telefono
        ? `Admite hasta ${TOPES_AJUSTES.telefono} caracteres.`
        : problemaDelTelefono(telefonoLimpio);
    const malCorreo = problemaDelCorreo(correo);
    const malLogo = logoLimpio && !logoValido(logoLimpio) ? 'Pega un enlace que empiece con https://' : null;
    setErrorNombre(malNombre);
    setErrorDomicilio(malDomicilio);
    setErrorTelefono(malTelefono);
    setErrorCorreo(malCorreo);
    setErrorLogo(malLogo);
    setErrorEnvio(null);
    if (malNombre || malDomicilio || malTelefono || malCorreo || malLogo) return;
    enCurso.current = true;
    setEnviando(true);
    try {
      alCrear(
        await servicio.crearRestaurante(
          {
            nombre: nombreLimpio,
            direccion: domicilioLimpio || undefined,
            telefono: telefonoLimpio || undefined,
            email: correo.trim() || undefined,
            logo_url: logoLimpio || undefined,
          },
          undefined,
          acepta,
        ),
      );
    } catch (e) {
      if (e instanceof ErrorApi && e.codigo === 'TERMINOS_CAMBIADOS') {
        // No se creó ni se aceptó nada. Con los de ahora en pantalla hace falta otro toque.
        const hay = await traerLosDeAhora(e.detalles['vigente']);
        setErrorEnvio(hay ? e.message : SIN_LOS_DE_AHORA);
        terminar();
        return;
      }
      const mensaje = e instanceof ErrorApi ? e.message : 'No pudimos crear tu restaurante. Inténtalo de nuevo.';
      if (e instanceof ErrorApi) {
        setErrorNombre(errorDeCampo(e, 'nombre') ?? null);
        setErrorDomicilio(errorDeCampo(e, 'direccion') ?? null);
        setErrorTelefono(errorDeCampo(e, 'telefono') ?? null);
      }
      // Quien dio de baja uno no lo ve en su lista y no sabe que sigue contando (T-4.48).
      const enElTope = e instanceof ErrorApi && e.codigo === 'TOPE_DE_RESTAURANTES';
      setErrorEnvio(enElTope ? `${mensaje} Los dados de baja también cuentan.` : mensaje);
      terminar();
    }
  }

  function terminar() {
    enCurso.current = false;
    setEnviando(false);
  }

  function alEnviar(evento: FormEvent) {
    evento.preventDefault();
    if (!textos) void crear();
  }

  return (
    <form className={c.paso} onSubmit={alEnviar} noValidate>
      <header className={c.encabezadoPaso}>
        <h2 className={c.tituloPaso}>¿Cómo se llama tu restaurante?</h2>
        <p className={c.textoPaso}>Así lo verán tus comensales en el menú.</p>
      </header>
      <Campo
        etiqueta="Nombre del restaurante"
        value={nombre}
        onChange={(e) => setNombre(e.target.value)}
        maxLength={TOPES.nombreRestaurante}
        autoComplete="organization"
        autoFocus
        error={errorNombre}
      />
      <Campo
        etiqueta="Domicilio"
        value={domicilio}
        onChange={(e) => setDomicilio(e.target.value)}
        autoComplete="street-address"
        error={errorDomicilio}
        ayuda={QUIEN_LOS_VE}
      />
      <Campo
        etiqueta="Teléfono"
        type="tel"
        inputMode="tel"
        value={telefono}
        onChange={(e) => setTelefono(e.target.value)}
        autoComplete="tel"
        error={errorTelefono}
        ayuda={QUIEN_LOS_VE}
      />
      <Campo
        etiqueta="Correo (opcional)"
        type="email"
        inputMode="email"
        value={correo}
        onChange={(e) => setCorreo(e.target.value)}
        autoComplete="email"
        error={errorCorreo}
        ayuda={`${PARA_QUE_EL_CORREO} Sin correo no hay respaldo si tu teléfono está apagado; lo puedes poner después en Ajustes. Si no es el correo con el que entras, te mandamos uno para confirmarlo.`}
      />
      <Campo
        etiqueta="Enlace a tu logo (opcional)"
        type="url"
        inputMode="url"
        value={logo}
        onChange={(e) => setLogo(e.target.value)}
        placeholder="https://"
        autoComplete="off"
        error={errorLogo}
        ayuda="Si aún no lo tienes a la mano, lo puedes poner después en Ajustes."
      />
      {aviso && (
        <p className={c.mensajeError} role="alert">
          {aviso}
        </p>
      )}
      <div className={textos ? estilosTextos.alCrear : undefined} onClickCapture={frenarToquePegado}>
        {textos && (
          <p className={estilosTextos.junto}>
            <Trozos trozos={textos.acepto} />
          </p>
        )}
        <div ref={refBoton} className={c.acciones}>
          <Boton
            type={textos ? 'button' : 'submit'}
            ancho
            cargando={enviando}
            onClick={
              textos
                ? () => {
                    alTocar(textos.version);
                    void crear(textos.version);
                  }
                : undefined
            }
          >
            {textos ? 'Acepto y sigo' : 'Continuar'}
          </Boton>
        </div>
      </div>
      {textos && <AvisoDelDueno textos={textos} />}
    </form>
  );
}

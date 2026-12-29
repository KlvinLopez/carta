import { useState, type FormEvent } from 'react';

import { Boton } from '../../compartido/componentes';
import { ErrorApi } from '../../compartido/http';
import { PARA_QUE_EL_CORREO, problemaDelCorreo, problemaDelTelefono, QUIEN_LOS_VE, TOPES_AJUSTES } from '../ajustes/servicio';
import { errorDeCampo, largoEnPuntos } from '../gestion/mensajes';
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

/**
 * Paso 1 · Tu restaurante: nombre; el domicilio y el teléfono que ven sus comensales (T-4.110, AC-48.11); y, si los
 * tiene, el correo de los avisos (T-4.29) y el enlace a su logo. Sólo el nombre es obligatorio para seguir.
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

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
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
    setEnviando(true);
    try {
      alCrear(
        await servicio.crearRestaurante({
          nombre: nombreLimpio,
          direccion: domicilioLimpio || undefined,
          telefono: telefonoLimpio || undefined,
          email: correo.trim() || undefined,
          logo_url: logoLimpio || undefined,
        }),
      );
    } catch (e) {
      const mensaje = e instanceof ErrorApi ? e.message : 'No pudimos crear tu restaurante. Inténtalo de nuevo.';
      if (e instanceof ErrorApi) {
        setErrorNombre(errorDeCampo(e, 'nombre') ?? null);
        setErrorDomicilio(errorDeCampo(e, 'direccion') ?? null);
        setErrorTelefono(errorDeCampo(e, 'telefono') ?? null);
      }
      // Quien dio de baja uno no lo ve en su lista y no sabe que sigue contando (T-4.48).
      const enElTope = e instanceof ErrorApi && e.codigo === 'TOPE_DE_RESTAURANTES';
      setErrorEnvio(enElTope ? `${mensaje} Los dados de baja también cuentan.` : mensaje);
      setEnviando(false);
    }
  }

  return (
    <form className={c.paso} onSubmit={(e) => void enviar(e)} noValidate>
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
        ayuda={`${PARA_QUE_EL_CORREO} Sin correo no te llega ningún aviso; lo puedes poner después en Ajustes. Si no es el correo con el que entras, te mandamos uno para confirmarlo.`}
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
      {errorEnvio && (
        <p className={c.mensajeError} role="alert">
          {errorEnvio}
        </p>
      )}
      <div className={c.acciones}>
        <Boton type="submit" ancho cargando={enviando}>
          Continuar
        </Boton>
      </div>
    </form>
  );
}

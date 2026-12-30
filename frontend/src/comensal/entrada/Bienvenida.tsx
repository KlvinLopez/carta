import { useState } from 'react';

import { Avatar, AvatarGrupo, Boton, Tarjeta } from '../../compartido/componentes';
import { Pantalla, estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import estilos from './Entrada.module.css';
import { AvisoConexion, type AvisoSondeo } from './AvisoConexion';
import { HojaAlias } from './HojaAlias';
import { useFocoEnTitulo } from './useFocoEnTitulo';
import type { DatosMesa, ResultadoAlias } from './useEntrada';

/** Sólo https: el logo lo escribe el operador y se pide desde el teléfono del comensal. */
function logoSeguro(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

export function Logo({ nombre, url }: { nombre: string; url?: string | null }) {
  const [fallo, setFallo] = useState(false);
  const seguro = logoSeguro(url);
  if (seguro && !fallo) {
    return (
      <img className={estilos.logo} src={seguro} alt="" referrerPolicy="no-referrer" onError={() => setFallo(true)} />
    );
  }
  // Sin logo (o el borde lo bloqueó): la inicial del restaurante, como texto.
  return (
    <span className={estilos.logo} aria-hidden="true">
      {[...nombre.trim()][0]?.toLocaleUpperCase('es') ?? 'C'}
    </span>
  );
}

const VISIBLES = 5;

export interface PropsBienvenida {
  datos: DatosMesa;
  /** El único aviso a pintar (por defecto el del sondeo de la mesa): `SesionMesa` lo elige entre varios. */
  aviso?: AvisoSondeo;
  onCambiarAlias: (alias: string) => Promise<ResultadoAlias>;
  /** Abre el menú de la mesa. */
  onVerMenu: () => void;
  /** «Agregar a alguien» (AC-42.5). */
  onAgregar?: () => void;
  /** Sube cada vez que la cuenta que cerró el personal se abre sola (AC-29.19): la hoja del nombre se cierra. */
  cierres?: number;
}

/** Tarjeta de bienvenida: restaurante, mesa, alias editable y aviso de privacidad. */
export function Bienvenida({ datos, aviso = datos.aviso, onCambiarAlias, onVerMenu, onAgregar, cierres = 0 }: PropsBienvenida) {
  const { sesion, yo, estado, regresa } = datos;
  const titulo = useFocoEnTitulo();
  const [editando, setEditando] = useState(false);
  // Al pintar y no en un efecto, como los filtros del menú: se va en el mismo paso en que entra la hoja de la cuenta.
  const [cierresVistos, setCierresVistos] = useState(cierres);
  if (cierres !== cierresVistos) {
    setCierresVistos(cierres);
    setEditando(false);
  }
  const restaurante = sesion.restaurante;
  const total = estado?.total_miembros ?? 1;
  const otros = estado?.miembros ?? [];

  return (
    <Pantalla llega>
      <header className={e.encabezado}>
        <div className={estilos.marca}>
          {restaurante.nombre ? (
            <>
              <Logo key={restaurante.logo_url} nombre={restaurante.nombre} url={restaurante.logo_url} />
              <span className={estilos.restaurante}>{restaurante.nombre}</span>
            </>
          ) : (
            // Aún sin nombre (lo trae el menú): se aparta el alto del logo para que al llegar no se muevan los botones.
            <span className={estilos.logo} style={{ visibility: 'hidden' }} aria-hidden="true" />
          )}
        </div>
        <p className={e.sobretitulo}>{regresa ? 'Qué bueno verte de nuevo' : 'Te damos la bienvenida'}</p>
        <h1 ref={titulo} tabIndex={-1} className={`${e.titulo} ${estilos.titulo}`}>
          Estás en la mesa {sesion.mesa.numero}
        </h1>
      </header>

      <AvisoConexion aviso={aviso} />

      <Tarjeta>
        <div className={estilos.yo}>
          <Avatar nombre={yo.alias} color={yo.color_avatar} tamano="grande" anillo />
          <div className={estilos.yoTexto}>
            <span className={estilos.etiqueta}>Así te ven en la mesa</span>
            <span className={estilos.alias}>{yo.alias}</span>
          </div>
          <Boton variante="secundario" compacto onClick={() => setEditando(true)} aria-label={`Cambiar mi nombre, ahora ${yo.alias}`}>
            Cambiar
          </Boton>
        </div>
      </Tarjeta>

      {total > 1 && (
        <Tarjeta tono="crema-baja">
          <div className={estilos.mesa}>
            <AvatarGrupo etiqueta="Comensales en la mesa">
              {otros.slice(0, VISIBLES).map((m) => (
                <Avatar key={m.id} nombre={m.alias} color={m.color_avatar} tamano="chico" />
              ))}
            </AvatarGrupo>
            <p className={e.texto}>{total} personas en la mesa</p>
          </div>
        </Tarjeta>
      )}

      <div className={`${e.acciones} ${estilos.caja}`}>
        <Boton ancho onClick={onVerMenu}>
          Ver el menú
        </Boton>
        {onAgregar && (
          <Boton ancho variante="secundario" onClick={onAgregar}>
            Agregar a alguien
          </Boton>
        )}
      </div>

      <p className={e.pie}>
        Sin cuenta: tu apodo y lo que pides los ven tu mesa y el restaurante, y una cookie recuerda tu lugar en esta mesa.
      </p>

      <HojaAlias abierta={editando} aliasActual={yo.alias} onCerrar={() => setEditando(false)} onGuardar={onCambiarAlias} />
    </Pantalla>
  );
}

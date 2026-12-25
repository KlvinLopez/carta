import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { Boton } from '../../compartido/componentes';
import { estilosPantalla as e } from '../../compartido/pantalla/Pantalla';
import { useSesion } from '../acceso/Sesion';
import { olvidarRestauranteElegido } from '../almacen';
import { borrarProgreso, leerProgreso } from '../alta/progreso';
import c from '../gestion/Gestion.module.css';
import { mensajeDe } from '../gestion/mensajes';
import { conPlazo } from '../gestion/plazo';
import { BotonDescargarCarta } from './BotonDescargarCarta';
import { constaQueNo, crearServicioBaja, type Baja } from './bajas';
import estilos from './Cerrado.module.css';
import { useRestauranteActivo } from './RestauranteActivo';

/**
 * El restaurante dado de baja, en el lugar de todo el panel (AC-44.9): que lo está, que sus datos siguen guardados,
 * cómo volver a abrir y su carta. El único plazo que se dice es el del PDF; nada habla de pedir el borrado (AC-44.6).
 */
export function RestauranteCerrado({ baja }: { baja: Baja }) {
  const { api, salir, saliendo } = useSesion();
  const { recargar } = useRestauranteActivo();
  const servicio = useMemo(() => crearServicioBaja(api), [api]);
  const [abriendo, setAbriendo] = useState(false);
  const [fallo, setFallo] = useState<string | null>(null);
  const ocupado = useRef(false);
  const titulo = useRef<HTMLHeadingElement>(null);

  useEffect(() => titulo.current?.focus(), []);

  async function volverAAbrir() {
    if (ocupado.current) return;
    ocupado.current = true;
    const rid = baja.restaurante_id;
    setAbriendo(true);
    setFallo(null);
    let texto: string | null = null;
    let releer = true;
    try {
      await conPlazo((signal) => servicio.reabrir(baja.id, signal));
    } catch (error) {
      if (constaQueNo(error)) {
        texto = mensajeDe(error, 'No pudimos volver a abrir. Inténtalo de nuevo.');
        releer = error.estado === 404; // lo que se ve aquí ya no es verdad
      } else {
        // Sin respuesta quizá sí abrió: se lee lo que consta antes de decir nada.
        try {
          const bajas = await conPlazo((signal) => servicio.bajas(signal));
          releer = !bajas.some((b) => b.id === baja.id);
          if (!releer) {
            texto = `No recibimos respuesta. Por ahora ${baja.nombre} sigue de baja. Puedes tocar «Volver a abrir» otra vez.`;
          }
        } catch {
          releer = false;
          texto = `No sabemos si ${baja.nombre} se abrió. Revisa tu conexión y toca «Volver a abrir» otra vez.`;
        }
      }
    }
    if (releer) await recargar(rid); // si ya abrió, esta pantalla desaparece aquí
    ocupado.current = false;
    setAbriendo(false);
    setFallo(texto);
  }

  return (
    <section className={estilos.cerrado} aria-labelledby="titulo-cerrado">
      <div className={e.ilustracion} aria-hidden="true">
        C
      </div>
      <h1 id="titulo-cerrado" ref={titulo} tabIndex={-1} className={estilos.titulo}>
        {baja.nombre} está de baja
      </h1>
      <p className={e.texto}>
        Tus datos quedan guardados, sin usarse. El PDF de tu carta se borra solo, a los 90 días como mucho; de lo demás te avisaremos antes de borrarlo.
      </p>
      <div className={estilos.volver}>
        <Boton ancho cargando={abriendo} conservarFoco onClick={() => void volverAAbrir()}>
          Volver a abrir
        </Boton>
        <p className={estilos.nota}>Vuelven los mismos QR, tu carta y los PIN de tu personal.</p>
        <p className={estilos.nota}>Quizá tengas que autorizar otra vez los teléfonos de tu personal.</p>
        {fallo && (
          <p className={c.error} role="alert">
            {fallo}
          </p>
        )}
      </div>
      <BotonDescargarCarta
        pedir={(signal) => servicio.cartaDeBaja(baja.id, signal)}
        alNoExistir={() => void recargar(baja.restaurante_id)}
      />
      <div className={estilos.otros}>
        <Link
          to="/admin/alta"
          className={estilos.enlace}
          onClick={() => {
            // Que el asistente no retome el de éste (el de otro restaurante a medias sí se conserva) y que el panel
            // no vuelva a mostrar el dado de baja al terminar.
            if (leerProgreso()?.restaurante.id === baja.restaurante_id) borrarProgreso();
            olvidarRestauranteElegido();
          }}
        >
          Crear otro restaurante
        </Link>
        <Boton variante="fantasma" compacto conservarFoco cargando={saliendo} onClick={() => void salir()}>
          Salir
        </Boton>
      </div>
    </section>
  );
}

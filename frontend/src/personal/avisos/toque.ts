// El toque de un aviso con la app del personal ya abierta: el worker no puede mover la ventana, así que manda la ruta y
// la app se mueve sola (AC-45.34). Con la sesión terminada se ve el PIN, y después de entrar, la mesa de esa ruta.
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

import { esAbrirEnElPersonal, rutaDelPersonal } from '../../avisos/mensajes';

export function useToqueDelAviso(slug: string): void {
  const navegar = useNavigate();
  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers?.addEventListener) return;
    const alMensaje = (evento: MessageEvent) => {
      if (!esAbrirEnElPersonal(evento.data)) return;
      // Sólo la app de este restaurante: otra ruta no se sigue, venga de donde venga el mensaje.
      const destino = rutaDelPersonal(evento.data.ruta);
      if (destino?.slug === slug) navegar(destino.ruta);
    };
    workers.addEventListener('message', alMensaje);
    workers.startMessages?.();
    return () => workers.removeEventListener('message', alMensaje);
  }, [slug, navegar]);
}

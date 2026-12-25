// Al tocar un aviso se abre Pedidos de ese restaurante (AC-45.20, ADR-025 §3). El worker manda un mensaje a la ventana
// abierta, o abre una con `?aviso=<id>`. Lo que trae no decide solo: sólo cambia algo si el restaurante es de la persona.
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { esAbrirEnElPanel, esUuid, PARAMETRO_DEL_AVISO, type AbrirEnElPanel } from '../../avisos/mensajes';
import { useRestauranteActivo } from '../armazon/RestauranteActivo';

export function ToqueDelAviso() {
  const { estado, elegir } = useRestauranteActivo();
  const navegar = useNavigate();
  const [consulta, setConsulta] = useSearchParams();
  const delAviso = consulta.get(PARAMETRO_DEL_AVISO);
  const [pedido, setPedido] = useState<AbrirEnElPanel | null>(null);

  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    const alMensaje = (evento: MessageEvent) => {
      if (esAbrirEnElPanel(evento.data)) setPedido(evento.data);
    };
    workers.addEventListener('message', alMensaje);
    workers.startMessages?.();
    return () => workers.removeEventListener('message', alMensaje);
  }, []);

  // El mensaje, con la ventana ya abierta.
  useEffect(() => {
    if (!pedido || estado.tipo !== 'listo') return;
    setPedido(null);
    const { pantalla, restauranteId } = pedido;
    if (restauranteId !== null) {
      if (!estado.restaurantes.some((r) => r.id === restauranteId)) return;
      elegir(restauranteId);
    }
    if (pantalla) navegar(`/admin/${pantalla}`);
  }, [pedido, estado]);

  // La ventana que abrió el worker: la ruta ya es la del aviso y falta elegir el restaurante.
  useEffect(() => {
    if (delAviso === null || estado.tipo !== 'listo') return;
    if (esUuid(delAviso) && estado.restaurantes.some((r) => r.id === delAviso)) {
      elegir(delAviso);
      consulta.delete(PARAMETRO_DEL_AVISO);
      setConsulta(consulta, { replace: true });
    } else {
      navegar('/admin', { replace: true });
    }
  }, [delAviso, estado]);

  return null;
}

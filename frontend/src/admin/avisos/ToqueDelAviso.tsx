// Al tocar un aviso se abre Pedidos de ese restaurante (AC-45.20, ADR-025 §3). El worker manda un mensaje a la ventana
// abierta, o abre una con `?aviso=<id>`. Lo que trae no decide solo: sólo cambia algo si el restaurante es de la persona.
import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { esUuid, PARAMETRO_DEL_AVISO } from '../../avisos/mensajes';
import { useRestauranteActivo } from '../armazon/RestauranteActivo';
import { useEsteTelefono } from './EsteTelefono';

export function ToqueDelAviso() {
  const { estado, elegir } = useRestauranteActivo();
  const { toque, olvidarToque } = useEsteTelefono();
  const navegar = useNavigate();
  const [consulta, setConsulta] = useSearchParams();
  const delAviso = consulta.get(PARAMETRO_DEL_AVISO);

  // El mensaje, con la ventana ya abierta. Lo guarda `EsteTelefonoProvider` hasta que hay lista con qué abrirlo.
  useEffect(() => {
    if (!toque || estado.tipo !== 'listo') return;
    olvidarToque();
    if (Date.now() >= toque.vence) return;
    const { pantalla, restauranteId } = toque;
    if (restauranteId !== null) {
      if (!estado.restaurantes.some((r) => r.id === restauranteId)) return;
      elegir(restauranteId);
    }
    if (pantalla) navegar(`/admin/${pantalla}`);
  }, [toque, estado]);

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

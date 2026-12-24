import { useState } from 'react';

import { Boton, HojaInferior, Tarjeta } from '../../compartido/componentes';
import { useRestauranteActivo } from './RestauranteActivo';
import estilos from './Armazon.module.css';

/** Nombre del restaurante activo; con más de uno abre una hoja inferior para cambiar. */
export function SelectorRestaurante() {
  const { estado, activo, cerrado, elegir } = useRestauranteActivo();
  const [abierta, setAbierta] = useState(false);
  if (estado.tipo !== 'listo' || (!activo && !cerrado)) return null;

  const nombre = activo?.nombre ?? cerrado!.nombre;
  const actual = activo?.id ?? cerrado!.restaurante_id;
  const todos = [
    ...estado.restaurantes.map((r) => ({ id: r.id, nombre: r.nombre, dadoDeBaja: false })),
    ...estado.bajas.map((b) => ({ id: b.restaurante_id, nombre: b.nombre, dadoDeBaja: true })),
  ];
  // Con uno solo no hay nada que elegir: se muestra como texto, no como un botón apagado.
  if (todos.length < 2) return <p className={estilos.nombreFijo}>{nombre}</p>;
  return (
    <>
      <Boton
        variante="fantasma"
        compacto
        className={estilos.selector}
        aria-haspopup="dialog"
        onClick={() => setAbierta(true)}
      >
        <span className={estilos.nombre}>{nombre}</span>
        <span aria-hidden="true">▾</span>
      </Boton>
      <HojaInferior
        abierta={abierta}
        onCerrar={() => setAbierta(false)}
        titulo="Tus restaurantes"
        descripcion="Elige cuál quieres administrar."
      >
        <ul className={estilos.restaurantes}>
          {todos.map((r) => (
            <li key={r.id}>
              <Tarjeta
                onClick={() => {
                  elegir(r.id);
                  setAbierta(false);
                }}
                aria-current={r.id === actual ? 'true' : undefined}
              >
                <strong>{r.nombre}</strong>
                {r.dadoDeBaja ? <span> · de baja</span> : r.id === actual && <span> · activo</span>}
              </Tarjeta>
            </li>
          ))}
        </ul>
      </HojaInferior>
    </>
  );
}

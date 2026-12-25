/**
 * Lo que vio el teléfono de un comensal, para cuando un paso falla en la CI sin dejar más que «no apareció» (T-4.74).
 * Los oyentes sólo apuntan: ni esperan ni leen en línea, para no cambiar los tiempos de lo que miran; los cuerpos se leen
 * al fallar, y uno de antes de una navegación el navegador ya puede no tenerlo. El registro de la CI es público: de cada
 * petición salen la ruta, las horas, el estado, el worker y cuánto traía la orden; de la pantalla, su texto; todo por
 * `limpio`.
 */
import { esperar, limpio } from './comun.mjs';

const DE_LA_MESA = /^\/api\/v1\/p\/(sesion|sesion\/entrar|mesa\/ver|orden(\/.*)?)$/;

async function deLaOrden(respuesta) {
  if (respuesta.status() === 304) return 'sin cuerpo';
  const cuerpo = await Promise.race([respuesta.json().catch(() => null), esperar(2000).then(() => null)]);
  if (!cuerpo) return 'cuerpo no disponible';
  if (cuerpo.error) return `error ${cuerpo.error.codigo}`;
  const orden = 'mi_orden' in cuerpo ? cuerpo.mi_orden : Array.isArray(cuerpo.items) ? cuerpo : undefined;
  if (orden === undefined) return 'sin mi_orden en el cuerpo';
  return orden === null ? 'mi_orden nula' : `mi_orden ${orden.estado} con ${orden.items.length} ítems`;
}

/** Se llama antes de la primera navegación. `hito` apunta lo que hace el guion y `contar` lo imprime todo. */
export function vigilarTelefono(pagina) {
  const inicio = Date.now();
  const reloj = () => `+${((Date.now() - inicio) / 1000).toFixed(3)}s`;
  const filas = [];
  const deCada = new Map();
  const llego = (peticion, dato) => Object.assign(deCada.get(peticion) ?? {}, { llego: reloj(), ...dato });
  pagina.on('request', (peticion) => {
    const ruta = new URL(peticion.url()).pathname;
    if (!DE_LA_MESA.test(ruta)) return;
    const fila = { pedida: reloj(), que: `${peticion.method()} ${ruta}` };
    filas.push(fila);
    deCada.set(peticion, fila);
  });
  pagina.on('response', (respuesta) => llego(respuesta.request(), { respuesta }));
  pagina.on('requestfailed', (peticion) => llego(peticion, { fallo: peticion.failure()?.errorText }));

  const unaFila = async ({ pedida, que, llego: cuando, respuesta, fallo, hito }) => {
    if (hito) return `  ${pedida} ${que}`;
    if (respuesta) {
      const worker = respuesta.headers()['x-carta-worker'] ?? '?';
      return `  ${pedida} ${que} → ${cuando} ${respuesta.status()} worker ${worker}, ${await deLaOrden(respuesta)}`;
    }
    return `  ${pedida} ${que} → ${cuando ? `${cuando} falló: ${fallo}` : 'sin respuesta'}`;
  };

  return {
    hito: (que) => filas.push({ pedida: reloj(), que, hito: true }),
    /** No lanza: corre cuando el paso ya falló y no puede tapar ese fallo. */
    async contar() {
      try {
        const texto = (textos) => textos.join(' | ').replace(/\s*\n\s*/g, ' · ').slice(0, 1500) || '(nada)';
        const hojas = texto(await pagina.getByRole('dialog').allInnerTexts());
        const toda = texto(await pagina.locator('body').allInnerTexts());
        const lineas = await Promise.all(filas.map(unaFila));
        console.log(limpio([`Lo que vio ese teléfono, a ${reloj()}:`, `  hoja: ${hojas}`, `  página: ${toda}`, ...lineas].join('\n')));
      } catch (error) {
        console.log(limpio(`No se pudo contar lo que vio el teléfono: ${error.message.split('\n')[0]}`));
      }
    },
  };
}

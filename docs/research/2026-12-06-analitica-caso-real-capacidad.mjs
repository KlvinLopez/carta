// Capacidad en disco de cada escenario de analítica, con las funciones del modelo del repositorio (no copia sus cifras).
// Lo llama 2026-12-06-analitica-caso-real.py: lee por la entrada estándar los MB medidos y escribe por la salida estándar los restaurantes
// que caben. Uso: echo '{...}' | node 2026-12-06-analitica-caso-real-capacidad.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as M from './2026-11-14-modelo-de-escenarios.mjs';

const aqui = dirname(fileURLToPath(import.meta.url));
const par = JSON.parse(readFileSync(join(aqui, '2026-11-14-parametros.json'), 'utf8'));
const s = M.valores(par);
const entrada = JSON.parse(readFileSync(0, 'utf8'));

// El disco que se paga hoy: el escalón «Con eventos, 2 procesos, Hobby» (volumen de 5 GB, 03 recursos-y-palancas §1).
const escalon = s.escalones.find((e) => e.id === 'hobby_eventos');
const perfil = s.disco_perfiles.mediano;

const salida = { volumen_gb: escalon.volumen_gb, escalon: escalon.nombre, base_vacia_mb: s.base_vacia_mb, mb_fijo: perfil.mb_fijo, modelo_del_repositorio: {
  mb_mes_eventos_mediano: perfil.mb_mes_eventos,
  mb_mes_visitas_mediano: perfil.mb_mes_visitas,
}, formas: {} };

for (const [forma, f] of Object.entries(entrada.formas)) {
  // Política vigente (03 §7): sesiones y órdenes `meses_sesiones` meses en línea, analítica `meses_analitica`.
  const vigente = perfil.mb_fijo + entrada.meses_sesiones * entrada.operacion_mb_mes + entrada.idempotencia_mb + f.mb_13_meses;
  // Con el historial a 30 días (propuesta aparte, sin decidir): un mes de sesiones y un mes de analítica.
  const treinta = perfil.mb_fijo + 1 * entrada.operacion_mb_mes + entrada.idempotencia_mb + f.mb_1_mes;
  salida.formas[forma] = {
    mb_por_restaurante_vigente: vigente,
    caben_vigente: M.cabenEnVolumen(vigente, s, escalon.volumen_gb),
    mb_por_restaurante_30_dias: treinta,
    caben_30_dias: M.cabenEnVolumen(treinta, s, escalon.volumen_gb),
  };
}

// Peor caso de «contar por día»: cada platillo de la carta se ve cada día (sin pasar de las vistas que hay en el día). Los topes de
// platillos de cada plan salen de la configuración vigente del modelo.
const cfg = M.configInicial();
const d = entrada.contar_por_dia;
salida.peor_caso_contar_por_dia = {};
for (const [plan, tope] of [['chef', cfg.topes.gratuito.platillos], ['master_chef', cfg.topes.servicio.platillos]]) {
  const filas_dia = Math.min(tope, d.vistas_de_platillo_al_dia) + d.tipos_sin_platillo;
  const mb13 = (filas_dia * d.bytes_por_fila * entrada.dias_13_meses) / 1e6;
  const mb1 = (filas_dia * d.bytes_por_fila * entrada.dias_mes) / 1e6;
  const vigente = perfil.mb_fijo + entrada.meses_sesiones * entrada.operacion_mb_mes + entrada.idempotencia_mb + mb13;
  const treinta = perfil.mb_fijo + entrada.operacion_mb_mes + entrada.idempotencia_mb + mb1;
  salida.peor_caso_contar_por_dia[plan] = {
    platillos_del_tope: tope,
    filas_por_dia: filas_dia,
    mb_13_meses: mb13,
    caben_vigente: M.cabenEnVolumen(vigente, s, escalon.volumen_gb),
    caben_30_dias: M.cabenEnVolumen(treinta, s, escalon.volumen_gb),
  };
}
process.stdout.write(JSON.stringify(salida));

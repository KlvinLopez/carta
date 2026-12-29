#!/usr/bin/env node
/**
 * Un CLI de mentira para las pruebas de `correrModelo` (T-4.68): hace, en orden, lo que diga `CLI_FALSO`. No sabe nada
 * de modelos ni de red. Cada paso es uno de:
 *
 *   { "peticion": {…} | "texto" }   deja una petición donde el CLI de verdad las deja (un texto sale tal cual);
 *                                   con "como": n reescribe la número n
 *   { "di": {…} }                   una línea de `stream-json`
 *   { "espera": ms }
 *   { "marca": "ruta" }             escribe un archivo: la prueba sabe que llegó hasta aquí
 *   { "nieto": "ruta" }             arranca un proceso hijo que no acaba y apunta los tres pid
 *   { "salir": código, "error": "texto" }
 */
import { spawn } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const crudos = String(process.env.OTEL_LOG_RAW_API_BODIES).replace(/^file:/, '');
let cuantas = 0;

for (const paso of JSON.parse(process.env.CLI_FALSO ?? '[]')) {
  if ('peticion' in paso) {
    const numero = paso.como ?? (cuantas += 1);
    mkdirSync(crudos, { recursive: true });
    writeFileSync(join(crudos, `${numero}.request.json`), typeof paso.peticion === 'string' ? paso.peticion : JSON.stringify(paso.peticion));
  } else if (paso.di) {
    process.stdout.write(`${JSON.stringify(paso.di)}\n`);
  } else if (paso.espera) {
    await new Promise((listo) => setTimeout(listo, paso.espera));
  } else if (paso.marca) {
    writeFileSync(paso.marca, 'llegó\n');
  } else if (paso.nieto) {
    const nieto = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    writeFileSync(`${paso.nieto}.parcial`, JSON.stringify({ vigia: process.ppid, cli: process.pid, nieto: nieto.pid }));
    renameSync(`${paso.nieto}.parcial`, paso.nieto);
  } else if ('salir' in paso) {
    if (paso.error) process.stderr.write(`${paso.error}\n`);
    process.exitCode = paso.salir;
    break;
  }
}

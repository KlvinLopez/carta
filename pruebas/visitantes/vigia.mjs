/**
 * Entre `modelo.mjs` y el CLI, para que un visitante no siga gastando solo (T-4.68). El plazo y el tope de respuestas
 * viven en quien lo lanza: si éste muere, también con `kill -9`, o se queda colgado, alguien tiene que matar al CLI.
 *
 *   node vigia.mjs <pid de quien lanza> <plazo en ms> <carpeta de trabajo> <programa> [argumentos…]
 *
 * Se lanza con su propio grupo de procesos. Corre el programa dentro, le deja la entrada y la salida, y si quien lanzó
 * desaparece o vence el plazo, borra la carpeta de trabajo (lleva capturas sin tapar) y mata al grupo entero.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';

/** Cada cuánto mira si quien lo lanzó sigue ahí. [supuesto] */
const MIRAR_CADA_MS = 200;

const [padre, plazoMs, trabajo, programa, ...argumentos] = process.argv.slice(2);
const hijo = spawn(programa, argumentos, { stdio: 'inherit' });

let matando = false;
function matarTodo() {
  if (matando) return;
  matando = true;
  const rematar = () => {
    try {
      rmSync(trabajo, { recursive: true, force: true });
    } finally {
      process.kill(-process.pid, 'SIGKILL'); // el grupo entero, este proceso incluido
    }
  };
  if (hijo.exitCode !== null || hijo.signalCode !== null) rematar();
  else {
    // Primero el programa: si no, podría volver a escribir en la carpeta recién borrada.
    hijo.on('exit', rematar);
    hijo.kill('SIGKILL');
  }
}

hijo.on('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(127);
});
hijo.on('exit', (codigo) => {
  if (!matando) process.exit(codigo ?? 137);
});

if (process.ppid !== Number(padre)) matarTodo();
setInterval(() => {
  if (process.ppid !== Number(padre)) matarTodo();
}, MIRAR_CADA_MS);
setTimeout(matarTodo, Number(plazoMs));

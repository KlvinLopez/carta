/** Lo que se le pide al simulador de iOS desde fuera, con `xcrun simctl` (T-4.100). */
import { execFileSync } from 'node:child_process';

export const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024 });

/** Instala la autoridad desechable de la corrida como si el dueño del teléfono confiara en ella. */
export const confiarEn = (udid, raiz) => simctl('keychain', udid, 'add-root-cert', raiz);

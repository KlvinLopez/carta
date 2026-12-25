// La entrada del worker de avisos: se construye sola, en un archivo (`vite.config.ts`, entorno `workerAvisos`).
import { instalarWorker, type Ambito } from './worker';

instalarWorker(self as unknown as Ambito);

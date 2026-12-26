/**
 * Un oído para los teléfonos simulados (T-4.100): escucha la bocina virtual a la que suena el teléfono y dice cuándo oyó
 * el aviso de Carta (dos tonos, 880 y 1175 Hz: `frontend/src/personal/alerta.ts`) o cualquier otro sonido.
 *
 * Qué prueba: que el sonido salió del teléfono, cuándo y cuántas veces. Qué no: que se oiga en un comedor, el volumen de
 * un aparato de verdad ni el interruptor de silencio del iPhone, que un simulador no tiene.
 *
 * En Linux, el «monitor» de PulseAudio. En un Mac, BlackHole, una tarjeta de sonido que sólo existe en el sistema.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const HZ = 16_000;
const VENTANA = 320; // 20 ms
const TONOS = [880, 1175];

/** Cuánta amplitud (0 a 1) hay de ese tono en la ventana. */
function amplitudDe(muestras, tono) {
  const k = 2 * Math.cos((2 * Math.PI * tono) / HZ);
  let a = 0;
  let b = 0;
  for (const m of muestras) [a, b] = [m + k * a - b, a];
  return (2 * Math.sqrt(Math.max(0, a * a + b * b - k * a * b))) / muestras.length;
}

export class Oido {
  static ordenes = {
    linux: ['parec', ['-d', 'bocina.monitor', '--format=s16le', `--rate=${HZ}`, '--channels=1', '--latency-msec=20', '--raw']],
    darwin: ['ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-i', ':BlackHole 2ch', '-ac', '1', '-ar', String(HZ), '-f', 's16le', '-flush_packets', '1', '-']],
  };

  constructor(orden = Oido.ordenes[process.platform]) {
    this.orden = orden;
    this.trozos = [];
    this.pendiente = Buffer.alloc(0);
    /** Cada campanada de Carta: el primer tono y, detrás, el segundo. */
    this.campanadas = [];
    /** Cada vez que empezó a sonar algo, sea lo que sea. */
    this.sonidos = [];
    this.ultimo = { tono: 0, sonido: 0 };
    this.error = '';
  }

  async empezar() {
    this.proceso = spawn(this.orden[0], this.orden[1], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proceso.stderr.on('data', (d) => (this.error += d));
    this.proceso.on('error', (e) => (this.error += e.message));
    this.proceso.stdout.on('data', (d) => this.oir(d, Date.now()));
    const limite = Date.now() + 15_000;
    while (this.trozos.length === 0) {
      if (Date.now() > limite || this.proceso.exitCode !== null) throw new Error(`No se pudo escuchar la bocina virtual: ${this.error.trim().split('\n').at(-1) || 'no llegó nada'}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    return this;
  }

  oir(datos, ahora) {
    this.trozos.push(datos);
    this.pendiente = Buffer.concat([this.pendiente, datos]);
    const enteras = Math.floor(this.pendiente.length / (VENTANA * 2));
    for (let v = 0; v < enteras; v += 1) {
      const muestras = new Float64Array(VENTANA);
      let energia = 0;
      for (let i = 0; i < VENTANA; i += 1) {
        muestras[i] = this.pendiente.readInt16LE((v * VENTANA + i) * 2) / 32768;
        energia += muestras[i] ** 2;
      }
      // La última ventana acaba de llegar; las de antes, hace 20 ms cada una.
      this.escuchar(muestras, Math.sqrt(energia / VENTANA), ahora - (enteras - 1 - v) * 20);
    }
    this.pendiente = this.pendiente.subarray(enteras * VENTANA * 2);
  }
  escuchar(muestras, fuerza, t) {
    if (fuerza > 0.002) {
      if (t - this.ultimo.sonido > 1000) this.sonidos.push({ t, fuerza });
      this.ultimo.sonido = t;
    }
    const [grave, aguda] = TONOS.map((hz) => amplitudDe(muestras, hz));
    // Un tono puro lleva casi toda la fuerza de la ventana (amplitud = fuerza × √2).
    const puro = (a) => a > 0.004 && a > fuerza;
    if (puro(grave) && t - this.ultimo.tono > 1000) {
      this.campanadas.push({ t, amplitud: grave, segunda: false });
      this.ultimo.tono = t;
    } else if (puro(aguda) && this.campanadas.length && t - this.ultimo.tono < 600) this.campanadas.at(-1).segunda = true;
  }

  /** Las campanadas completas (los dos tonos) entre dos momentos. */
  entre(desde, hasta = Date.now()) {
    return this.campanadas.filter((c) => c.t >= desde && c.t <= hasta && c.segunda);
  }
  async parar(archivo) {
    this.proceso.kill('SIGINT');
    if (!archivo) return;
    const datos = Buffer.concat(this.trozos);
    const cabecera = Buffer.alloc(44);
    cabecera.write('RIFF', 0);
    cabecera.writeUInt32LE(36 + datos.length, 4);
    cabecera.write('WAVEfmt ', 8);
    cabecera.writeUInt32LE(16, 16);
    cabecera.writeUInt16LE(1, 20);
    cabecera.writeUInt16LE(1, 22);
    cabecera.writeUInt32LE(HZ, 24);
    cabecera.writeUInt32LE(HZ * 2, 28);
    cabecera.writeUInt16LE(2, 32);
    cabecera.writeUInt16LE(16, 34);
    cabecera.write('data', 36);
    cabecera.writeUInt32LE(datos.length, 40);
    writeFileSync(archivo, Buffer.concat([cabecera, datos]));
  }
}

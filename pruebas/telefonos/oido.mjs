/**
 * Un oído para los teléfonos simulados (T-4.100): escucha la bocina virtual a la que suena el teléfono y dice cuándo oyó
 * el aviso de Carta o cualquier otro sonido. Qué notas trae el aviso se lo dice quien lo crea (`notasDeLaCampana`).
 *
 * Qué prueba: que el sonido salió del teléfono, cuándo y cuántas veces. Qué no: que se oiga en un comedor, el volumen de
 * un aparato de verdad ni el interruptor de silencio del iPhone, que un simulador no tiene.
 *
 * El emulador de Android escribe en un archivo lo que suena (`QEMU_AUDIO_DRV=wav`) y aquí se lee conforme crece; en
 * silencio no crece. En un Mac se graba BlackHole, una tarjeta de sonido que sólo existe en el sistema.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync, writeFileSync } from 'node:fs';

const CABECERA = 44;
/** Hasta qué armónico se suma: una nota con armónicos reparte ahí su fuerza. */
const ARMONICOS = 4;

/** Cuánta amplitud (0 a 1) hay de ese tono en la ventana. */
function amplitudDe(muestras, tono, hz) {
  const k = 2 * Math.cos((2 * Math.PI * tono) / hz);
  let a = 0;
  let b = 0;
  for (const m of muestras) [a, b] = [m + k * a - b, a];
  return (2 * Math.sqrt(Math.max(0, a * a + b * b - k * a * b))) / muestras.length;
}

/** Cuánta hay de una nota, con sus armónicos. */
const amplitudDeLaNota = (muestras, nota, hz) => Math.hypot(...Array.from({ length: ARMONICOS }, (_, k) => nota * (k + 1)).filter((tono) => tono < hz / 2).map((tono) => amplitudDe(muestras, tono, hz)));

export class Oido {
  /** `notas`: las del aviso, en orden, con su tono (`hz`) y cuándo empiezan y acaban, en segundos. */
  constructor({ notas, archivo = process.env.BOCINA }) {
    this.notas = notas;
    this.dura = (notas.at(-1).hasta - notas[0].desde) * 1000;
    this.archivo = process.platform === 'darwin' ? null : archivo;
    [this.hz, this.canales] = this.archivo ? [44_100, 2] : [16_000, 1];
    this.ventana = Math.round(this.hz * 0.02) * this.canales; // 20 ms
    this.trozos = [];
    this.pendiente = Buffer.alloc(0);
    /** Cada vez que empezó el aviso de Carta. `van` es cuántas de sus notas se oyeron, en orden. */
    this.campanadas = [];
    /** Cada vez que empezó a sonar algo, sea lo que sea. */
    this.sonidos = [];
    this.ultimoSonido = 0;
    /** La nota que sonaba en la ventana anterior. */
    this.sonaba = null;
    this.error = '';
  }

  async empezar() {
    if (this.archivo) {
      if (!existsSync(this.archivo)) throw new Error(`El emulador no abrió su salida de sonido: ${this.archivo}`);
      const fd = openSync(this.archivo, 'r');
      const trozo = Buffer.alloc(1 << 16);
      let donde = CABECERA;
      this.reloj = setInterval(() => {
        for (let leidos; (leidos = readSync(fd, trozo, 0, trozo.length, donde)) > 0; donde += leidos) this.oir(Buffer.from(trozo.subarray(0, leidos)), Date.now());
      }, 20);
      this.soltar = () => closeSync(fd);
      return this;
    }
    this.proceso = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-i', ':BlackHole 2ch', '-ac', '1', '-ar', String(this.hz), '-f', 's16le', '-flush_packets', '1', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proceso.stderr.on('data', (d) => (this.error += d));
    this.proceso.on('error', (e) => (this.error += e.message));
    this.proceso.stdout.on('data', (d) => this.oir(d, Date.now()));
    const limite = Date.now() + 15_000;
    while (this.trozos.length === 0) {
      if (Date.now() > limite || this.proceso.exitCode !== null) throw new Error(`No se pudo escuchar la bocina virtual: ${this.error.trim().split('\n').at(-1) || 'no llegó nada'}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    // El control del oído: un sonido de la propia Mac. macOS puede negarle el micrófono a quien graba y entregarle ceros sin
    // decir nada; con un oído sordo, «no sonó» no querría decir nada.
    spawn('afplay', ['/System/Library/Sounds/Ping.aiff'], { stdio: 'ignore' }).on('error', () => undefined);
    for (let vez = 0; this.sonidos.length === 0; vez += 1) {
      if (vez === 80) {
        await this.parar();
        throw new Error('la grabadora no oye ni un sonido de la propia Mac');
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return this;
  }

  oir(datos, ahora) {
    this.trozos.push(datos);
    this.pendiente = Buffer.concat([this.pendiente, datos]);
    const enteras = Math.floor(this.pendiente.length / (this.ventana * 2));
    const largo = this.ventana / this.canales;
    for (let v = 0; v < enteras; v += 1) {
      const muestras = new Float64Array(largo);
      let energia = 0;
      for (let i = 0; i < largo; i += 1) {
        for (let c = 0; c < this.canales; c += 1) muestras[i] += this.pendiente.readInt16LE((v * this.ventana + i * this.canales + c) * 2) / 32768 / this.canales;
        energia += muestras[i] ** 2;
      }
      // La última ventana acaba de llegar; las de antes, hace 20 ms cada una.
      this.escuchar(muestras, Math.sqrt(energia / largo), ahora - (enteras - 1 - v) * 20);
    }
    this.pendiente = this.pendiente.subarray(enteras * this.ventana * 2);
  }
  escuchar(muestras, fuerza, t) {
    // El emulador entrega el sonido muy bajito (0.006 de máximo) y el silencio, en cero exacto.
    if (fuerza > 0.0003) {
      if (t - this.ultimoSonido > 1000) this.sonidos.push({ t, fuerza });
      this.ultimoSonido = t;
    }
    // Una nota lleva casi toda la fuerza de la ventana (amplitud = fuerza × √2); un ruido, no.
    const suena = [...new Set(this.notas.map((n) => n.hz))].find((hz) => {
      const a = amplitudDeLaNota(muestras, hz, this.hz);
      return a > 0.0004 && a > fuerza;
    });
    // Cuenta donde empieza: la misma nota dos veces lleva un silencio en medio.
    const empieza = suena !== undefined && suena !== this.sonaba;
    this.sonaba = suena;
    if (!empieza) return;
    const actual = this.campanadas.at(-1);
    const aMedias = actual && actual.van < this.notas.length && t - actual.t < this.dura + 500;
    if (aMedias) actual.van += Number(suena === this.notas[actual.van].hz);
    else if (suena === this.notas[0].hz) this.campanadas.push({ t, van: 1 });
  }

  /** Los avisos completos (todas sus notas, en orden) que empezaron entre dos momentos. */
  entre(desde, hasta = Date.now()) {
    return this.campanadas.filter((c) => c.t >= desde && c.t <= hasta && c.van === this.notas.length);
  }
  async parar(archivo) {
    clearInterval(this.reloj);
    this.soltar?.();
    this.proceso?.kill('SIGINT');
    if (!archivo) return;
    const datos = Buffer.concat(this.trozos);
    const cabecera = Buffer.alloc(44);
    cabecera.write('RIFF', 0);
    cabecera.writeUInt32LE(36 + datos.length, 4);
    cabecera.write('WAVEfmt ', 8);
    cabecera.writeUInt32LE(16, 16);
    cabecera.writeUInt16LE(1, 20);
    cabecera.writeUInt16LE(this.canales, 22);
    cabecera.writeUInt32LE(this.hz, 24);
    cabecera.writeUInt32LE(this.hz * 2 * this.canales, 28);
    cabecera.writeUInt16LE(2 * this.canales, 32);
    cabecera.writeUInt16LE(16, 34);
    cabecera.write('data', 36);
    cabecera.writeUInt32LE(datos.length, 40);
    writeFileSync(archivo, Buffer.concat([cabecera, datos]));
  }
}

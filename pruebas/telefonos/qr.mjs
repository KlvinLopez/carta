/** Un QR como imagen PNG, para colgarlo delante de la cámara de un teléfono simulado (T-4.100). */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { PRODUCTO } from './entorno.mjs';

const qrcode = createRequire(join(PRODUCTO, 'frontend', 'package.json'))('qrcode-generator');

/** Con su margen blanco: sin él, ningún lector lo encuentra. `lado` es el tamaño del cuadro completo. */
export function pintarQr(texto, archivo, { lado = 1024, margen = 4 } = {}) {
  const qr = qrcode(0, 'M');
  qr.addData(texto);
  qr.make();
  const celdas = qr.getModuleCount() + margen * 2;
  const filas = [];
  for (let y = 0; y < lado; y += 1) {
    const fila = Buffer.alloc(1 + lado, 0xff);
    fila[0] = 0;
    const f = Math.floor((y * celdas) / lado) - margen;
    for (let x = 0; x < lado; x += 1) {
      const c = Math.floor((x * celdas) / lado) - margen;
      if (f >= 0 && c >= 0 && f < qr.getModuleCount() && c < qr.getModuleCount() && qr.isDark(f, c)) fila[1 + x] = 0;
    }
    filas.push(fila);
  }
  const trozo = (tipo, datos) => {
    const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
    const largo = Buffer.alloc(4);
    largo.writeUInt32BE(datos.length);
    const suma = Buffer.alloc(4);
    suma.writeUInt32BE(crc32(cuerpo));
    return Buffer.concat([largo, cuerpo, suma]);
  };
  const cabecera = Buffer.alloc(13);
  cabecera.writeUInt32BE(lado, 0);
  cabecera.writeUInt32BE(lado, 4);
  cabecera.set([8, 0, 0, 0, 0], 8); // 8 bits, escala de grises
  writeFileSync(archivo, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), trozo('IHDR', cabecera), trozo('IDAT', deflateSync(Buffer.concat(filas))), trozo('IEND', Buffer.alloc(0))]));
  return archivo;
}

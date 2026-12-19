import { useEffect, useState } from 'react';

import estilos from './Llave.module.css';

const MARGEN = 4; // módulos de zona de silencio que pide el estándar

/**
 * El QR de la llave (AC-42.5), dibujado en el teléfono con `qrcode-generator`, que entra por `import()`: el presupuesto de
 * 250 KB del paquete de entrada no lo cuenta y sólo se pide al abrir «Agregar a alguien». Lleva el enlace tal cual
 * (`https://<dominio>/m/llave#<secreto>`): leído con la cámara abre Carta. Mientras llega el trazo, las cifras escritas ya se ven.
 * Sólo vive en pantalla: no se escribe en ningún almacén.
 */
export function CodigoQr({ enlace }: { enlace: string }) {
  const [trazo, setTrazo] = useState<{ lado: number; d: string } | null>(null);
  useEffect(() => {
    let vivo = true;
    setTrazo(null);
    void import('qrcode-generator')
      .then(({ default: qrcode }) => {
        if (!vivo) return;
        const qr = qrcode(0, 'M');
        qr.addData(enlace, 'Byte');
        qr.make();
        const n = qr.getModuleCount();
        let d = '';
        for (let f = 0; f < n; f++) for (let c = 0; c < n; c++) if (qr.isDark(f, c)) d += `M${c + MARGEN} ${f + MARGEN}h1v1h-1z`;
        setTrazo({ lado: n + MARGEN * 2, d });
      })
      .catch(() => {
        // Sin QR las seis cifras bastan.
      });
    return () => {
      vivo = false;
    };
  }, [enlace]);
  if (!trazo) return null;
  return (
    <svg className={estilos.qr} viewBox={`0 0 ${trazo.lado} ${trazo.lado}`} role="img" aria-label="Código QR de la llave" shapeRendering="crispEdges">
      <rect width={trazo.lado} height={trazo.lado} fill="#ffffff" />
      <path d={trazo.d} fill="#1a1a1a" />
    </svg>
  );
}

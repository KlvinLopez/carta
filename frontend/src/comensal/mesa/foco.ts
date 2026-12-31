/** Lo que tenía el foco se fue (o quedó escondido): sin llevarlo a otra parte, el teclado y el lector empiezan de cero. */
export function perdioElFoco(): boolean {
  const foco = document.activeElement;
  return !foco || foco === document.body || !foco.isConnected || foco.closest('[hidden]') !== null;
}

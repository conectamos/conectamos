export type IdentidadPayJoy = { payjoyOculto?: boolean };

export function puedeVerPayJoy(session: IdentidadPayJoy | null | undefined): boolean {
  return Boolean(session && session.payjoyOculto !== true);
}

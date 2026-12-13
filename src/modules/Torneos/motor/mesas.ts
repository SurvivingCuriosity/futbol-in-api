import { Fase, Partido } from "./tipos";

type Opciones = {
  /** Mesas en uso, en el orden en que se prefieren */
  mesas: number[];
  /** Mesas válidas por fase; sin valor = todas */
  permitidas?: Partial<Record<Fase, number[]>>;
  /** Tiempo mínimo entre el final de un partido y la siguiente llamada */
  descansoMs?: number;
  ahora: number;
};

const ORDEN_FASE: Record<Fase, number> = { grupos: 0, cuadro: 1 };
const ocupaMesa = (p: Partido) => p.estado === "llamado" || p.estado === "en_juego";

/**
 * Llama a las mesas libres los siguientes partidos jugables: primero grupos,
 * después las rondas más tempranas. Nunca llama a una pareja que está jugando,
 * que ya ha sido llamada o que aún no ha descansado.
 */
export const asignarMesas = (
  partidos: Partido[],
  { mesas, permitidas = {}, descansoMs = 0, ahora }: Opciones
): Partido[] => {
  const libres = mesas.filter((m) => !partidos.some((p) => ocupaMesa(p) && p.mesa === m));
  const noDisponibles = new Set<string>();
  for (const p of partidos) {
    const descansando =
      p.terminadoEn !== undefined && ahora - p.terminadoEn < descansoMs;
    if (ocupaMesa(p) || descansando) {
      if (p.parejaA) noDisponibles.add(p.parejaA);
      if (p.parejaB) noDisponibles.add(p.parejaB);
    }
  }

  const cola = partidos
    .filter((p) => p.estado === "pendiente" && p.parejaA && p.parejaB)
    .sort(
      (x, y) =>
        ORDEN_FASE[x.fase] - ORDEN_FASE[y.fase] ||
        x.ronda - y.ronda ||
        x.posicion - y.posicion ||
        (x.grupo ?? 0) - (y.grupo ?? 0)
    );

  const llamadas = new Map<string, number>();
  for (const p of cola) {
    if (!libres.length) break;
    if (noDisponibles.has(p.parejaA!) || noDisponibles.has(p.parejaB!)) continue;
    const i = libres.findIndex((m) => permitidas[p.fase]?.includes(m) ?? true);
    if (i === -1) continue;
    llamadas.set(p.id, libres.splice(i, 1)[0]);
    noDisponibles.add(p.parejaA!).add(p.parejaB!);
  }

  return partidos.map((p) =>
    llamadas.has(p.id) ? { ...p, estado: "llamado", mesa: llamadas.get(p.id)! } : p
  );
};

import { FilaClasificacion, ParejaSorteo, Partido } from "./tipos";

const barajar = <T>(lista: T[], azar: () => number): T[] => {
  const r = [...lista];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(azar() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
};

/** Todos contra todos por el método del círculo: nadie repite dentro de una ronda */
const calendario = (ids: string[]): [string, string][][] => {
  const mesa: (string | null)[] = ids.length % 2 ? [...ids, null] : [...ids];
  const n = mesa.length;
  const rondas: [string, string][][] = [];
  for (let r = 0; r < n - 1; r++) {
    const ronda: [string, string][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = mesa[i];
      const b = mesa[n - 1 - i];
      if (a && b) ronda.push([a, b]);
    }
    rondas.push(ronda);
    mesa.splice(1, 0, mesa.pop()!);
  }
  return rondas;
};

/**
 * Reparte las parejas en `numGrupos` grupos y genera sus partidos.
 * Las cabezas de serie van primero, una por grupo; el resto se sortea.
 */
export const generarGrupos = (
  parejas: ParejaSorteo[],
  numGrupos: number,
  azar: () => number = Math.random
): { grupos: string[][]; partidos: Partido[] } => {
  if (numGrupos < 1 || parejas.length < numGrupos * 2) {
    throw new Error("Cada grupo necesita al menos 2 parejas");
  }
  const cabezas = parejas
    .filter((p) => p.cabezaDeSerie !== undefined)
    .sort((a, b) => a.cabezaDeSerie! - b.cabezaDeSerie!);
  const resto = barajar(
    parejas.filter((p) => p.cabezaDeSerie === undefined),
    azar
  );

  const grupos: string[][] = Array.from({ length: numGrupos }, () => []);
  [...cabezas, ...resto].forEach((p, i) => {
    // En serpiente: la fila par va de izquierda a derecha y la impar vuelve
    const fila = Math.floor(i / numGrupos);
    const col = i % numGrupos;
    grupos[fila % 2 ? numGrupos - 1 - col : col].push(p.id);
  });

  const partidos: Partido[] = grupos.flatMap((ids, grupo) =>
    calendario(ids).flatMap((ronda, r) =>
      ronda.map(([parejaA, parejaB], posicion) => ({
        id: `g${grupo}-r${r + 1}-${posicion}`,
        fase: "grupos" as const,
        grupo,
        ronda: r + 1,
        posicion,
        parejaA,
        parejaB,
        estado: "pendiente" as const,
        juegos: [],
        ganador: null,
        mesa: null,
      }))
    )
  );
  return { grupos, partidos };
};

/**
 * Tabla de un grupo. Orden: partidos ganados, enfrentamiento directo entre las
 * empatadas, diferencia de goles, goles a favor y, si todo coincide, el orden
 * recibido en `ids`.
 */
export const clasificarGrupo = (
  ids: string[],
  partidos: Partido[]
): FilaClasificacion[] => {
  const terminados = partidos.filter(
    (p) => p.estado === "finalizado" && p.ganador && p.parejaA && p.parejaB
  );
  const filas = new Map<string, FilaClasificacion>(
    ids.map((pareja) => [
      pareja,
      { pareja, jugados: 0, ganados: 0, perdidos: 0, golesFavor: 0, golesContra: 0 },
    ])
  );
  for (const p of terminados) {
    const lados = [
      { fila: filas.get(p.parejaA!), favor: "a", contra: "b" },
      { fila: filas.get(p.parejaB!), favor: "b", contra: "a" },
    ] as const;
    for (const { fila, favor, contra } of lados) {
      if (!fila) continue;
      fila.jugados++;
      if (p.ganador === fila.pareja) fila.ganados++;
      else fila.perdidos++;
      for (const j of p.juegos) {
        fila.golesFavor += j[favor];
        fila.golesContra += j[contra];
      }
    }
  }

  /** Victorias de `id` contra las otras parejas con sus mismos partidos ganados */
  const directo = (id: string) => {
    const mias = filas.get(id)!.ganados;
    return terminados.filter((p) => {
      const rival = p.parejaA === id ? p.parejaB! : p.parejaA!;
      return (
        p.ganador === id && rival !== id && filas.get(rival)?.ganados === mias
      );
    }).length;
  };

  return [...filas.values()].sort(
    (x, y) =>
      y.ganados - x.ganados ||
      directo(y.pareja) - directo(x.pareja) ||
      y.golesFavor - y.golesContra - (x.golesFavor - x.golesContra) ||
      y.golesFavor - x.golesFavor ||
      ids.indexOf(x.pareja) - ids.indexOf(y.pareja)
  );
};

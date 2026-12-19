import { Juego, Partido } from "./tipos";

/** Lo siguiente que le toca a una pareja en un torneo en curso */
export type Paso =
  | { tipo: "te_toca"; partido: string; rival: string; mesa: number | null }
  /** `juegos` lleva los goles de la pareja en `a`, juegue en el lado que juegue */
  | { tipo: "confirmar"; partido: string; rival: string; juegos: Juego[] }
  | { tipo: "espera"; motivo: "confirmacion" | "disputa" | "mesa"; partido: string; rival: string }
  /** `entre`: quiénes juegan el partido del que sale el rival, si ya se sabe */
  | { tipo: "espera"; motivo: "rival"; partido: string; entre: [string | null, string | null] }
  | { tipo: "espera"; motivo: "grupos" };

/**
 * Qué tiene que hacer una pareja: primero lo que le pide algo (confirmar un
 * resultado, ir a jugar) y, si no hay nada de eso, la única cosa por la que
 * espera. Lista vacía = ya no le queda nada en el torneo.
 *
 * @param enviados quién envió el resultado de cada partido en estado `enviado`
 */
export const pasosDe = (partidos: Partido[], pareja: string, enviados: Record<string, string> = {}): Paso[] => {
  const mios = partidos
    .filter((p) => p.estado !== "finalizado" && (p.parejaA === pareja || p.parejaB === pareja))
    .sort((x, y) => x.ronda - y.ronda || x.posicion - y.posicion);
  const rivalDe = (p: Partido) => (p.parejaA === pareja ? p.parejaB : p.parejaA);

  const confirmar: Paso[] = [];
  const jugar: Paso[] = [];
  const esperas: Paso[] = [];
  for (const p of mios) {
    const rival = rivalDe(p);
    if (!rival) {
      const previo = partidos.find((x) => (x.siguienteGanador?.partido === p.id || x.siguientePerdedor?.partido === p.id) && x.estado !== "finalizado");
      esperas.push({ tipo: "espera", motivo: "rival", partido: p.id, entre: [previo?.parejaA ?? null, previo?.parejaB ?? null] });
    } else if (p.estado === "enviado" && enviados[p.id] !== pareja) {
      const juegos = p.parejaA === pareja ? p.juegos : p.juegos.map((j) => ({ a: j.b, b: j.a }));
      confirmar.push({ tipo: "confirmar", partido: p.id, rival, juegos });
    } else if (p.estado === "llamado" || p.estado === "en_juego") {
      jugar.push({ tipo: "te_toca", partido: p.id, rival, mesa: p.mesa });
    } else {
      const motivo = p.estado === "enviado" ? "confirmacion" : p.estado === "disputa" ? "disputa" : "mesa";
      esperas.push({ tipo: "espera", motivo, partido: p.id, rival });
    }
  }
  if (confirmar.length || jugar.length) return [...confirmar, ...jugar];
  if (esperas.length) return [esperas[0]];

  // Jugó sus grupos y el cuadro aún no existe: depende de cómo acaben los demás
  const jugoGrupos = partidos.some((p) => p.fase === "grupos" && (p.parejaA === pareja || p.parejaB === pareja));
  return jugoGrupos && !partidos.some((p) => p.fase === "cuadro") ? [{ tipo: "espera", motivo: "grupos" }] : [];
};

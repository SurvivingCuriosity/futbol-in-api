import { Destino, Formato, Juego, Lado, Partido, Formatos } from "./tipos";

const slot = (lado: Lado) => (lado === "A" ? "parejaA" : "parejaB");
const otro = (lado: Lado): Lado => (lado === "A" ? "B" : "A");
const buscar = (ps: Partido[], id: string) => {
  const p = ps.find((x) => x.id === id);
  if (!p) throw new Error(`No existe el partido ${id}`);
  return p;
};

// Las funciones de abajo modifican la lista: las públicas trabajan sobre una copia.

/** Pone una pareja en su hueco; si allí la esperaba una retirada, pasa sin jugar */
const colocar = (ps: Partido[], destino: Destino, pareja: string, ahora: number) => {
  const p = buscar(ps, destino.partido);
  p[slot(destino.lado)] = pareja;
  if (p.ausente === otro(destino.lado)) cerrar(ps, p, pareja, [], ahora, true);
};

/** La pareja pierde ese partido sin jugarlo */
const darPorPerdido = (ps: Partido[], p: Partido, pareja: string, ahora: number) => {
  // Ya cerrado: si lo ganó sin jugar porque su rival tampoco estaba, pasó al siguiente y tampoco lo juega.
  // No se vuelve a cerrar: eso devolvería al cuadro a la rival, que también está retirada.
  if (p.estado === "finalizado") {
    if (p.ganador === pareja && p.siguienteGanador) {
      darPorPerdido(ps, buscar(ps, p.siguienteGanador.partido), pareja, ahora);
    }
    return;
  }
  const lado: Lado = p.parejaA === pareja ? "A" : "B";
  const rival = p[slot(otro(lado))];
  if (rival) cerrar(ps, p, rival, [], ahora, true);
  else p.ausente = lado;
};

const cerrar = (
  ps: Partido[],
  p: Partido,
  ganador: string,
  juegos: Juego[],
  ahora: number,
  /** La perdedora se ha retirado del torneo */
  retirada = false
) => {
  const perdedor = p.parejaA === ganador ? p.parejaB : p.parejaA;
  Object.assign(p, { estado: "finalizado", ganador, juegos, terminadoEn: ahora });
  if (p.siguienteGanador) colocar(ps, p.siguienteGanador, ganador, ahora);
  if (p.siguientePerdedor && perdedor) {
    colocar(ps, p.siguientePerdedor, perdedor, ahora);
    // Quien perdió por retirada tampoco juega el partido al que cae
    if (retirada) {
      darPorPerdido(ps, buscar(ps, p.siguientePerdedor.partido), perdedor, ahora);
    }
  }
};

/**
 * Orden de entrada al cuadro tras la fase de grupos: todos los primeros, luego
 * todos los segundos… Cada tanda se coloca desplazada para que dos parejas del
 * mismo grupo no se crucen en la primera ronda.
 *
 * @param grupos clasificación final de cada grupo, de mejor a peor
 */
export const ordenarClasificados = (grupos: string[][], pasan: number): string[] => {
  const orden: string[] = [];
  for (let t = 0; t < pasan; t++) {
    const tanda = grupos
      .map((_, i) => grupos[(i + t) % grupos.length][t])
      .filter((id) => id !== undefined);
    orden.push(...(t % 2 ? tanda.reverse() : tanda));
  }
  return orden;
};

/** Orden de las cabezas de serie en un cuadro: [1,2] → [1,4,2,3] → [1,8,4,5,2,7,3,6]… */
const siembra = (huecos: number) => {
  let puestos = huecos < 2 ? [1] : [1, 2];
  while (puestos.length < huecos) {
    const n = puestos.length * 2;
    puestos = puestos.flatMap((s) => [s, n + 1 - s]);
  }
  return puestos;
};

const base = { estado: "pendiente", juegos: [], ganador: null, mesa: null } as const;

/**
 * Cuadro de eliminación simple. `parejas` llega de mejor a peor: la 1ª y la 2ª
 * solo pueden cruzarse en la final y las exenciones son para las mejores.
 */
export const generarCuadro = (
  parejas: string[],
  { tercerPuesto = false }: { tercerPuesto?: boolean } = {}
): Partido[] => {
  if (parejas.length < 2) throw new Error("Hacen falta al menos 2 parejas");
  const rondas = Math.ceil(Math.log2(parejas.length));

  const puestos = siembra(2 ** rondas);
  const ps: Partido[] = [];
  for (let r = 1; r <= rondas; r++) {
    for (let pos = 0; pos < 2 ** (rondas - r); pos++) {
      ps.push({
        ...base,
        juegos: [],
        id: `c-r${r}-${pos}`,
        fase: "cuadro",
        ronda: r,
        posicion: pos,
        parejaA: r === 1 ? parejas[puestos[pos * 2] - 1] ?? null : null,
        parejaB: r === 1 ? parejas[puestos[pos * 2 + 1] - 1] ?? null : null,
        ...(r < rondas && {
          siguienteGanador: {
            partido: `c-r${r + 1}-${pos >> 1}`,
            lado: pos % 2 ? "B" : "A",
          },
        }),
      });
    }
  }

  // Con 3 parejas una semifinal es una exención y no deja perdedora
  if (tercerPuesto && parejas.length >= 4) {
    ps.push({
      ...base,
      juegos: [],
      id: "c-3",
      fase: "cuadro",
      ronda: rondas,
      posicion: 1,
      parejaA: null,
      parejaB: null,
    });
    for (const semi of ps.filter((p) => p.ronda === rondas - 1)) {
      semi.siguientePerdedor = { partido: "c-3", lado: semi.posicion ? "B" : "A" };
    }
  }

  // Exenciones: la pareja sin rival pasa directamente
  for (const p of ps.filter((p) => p.ronda === 1 && p.parejaA && !p.parejaB)) {
    Object.assign(p, { estado: "finalizado", ganador: p.parejaA });
    colocar(ps, p.siguienteGanador!, p.parejaA!, 0);
  }
  return ps;
};

export const ID_FINAL_DOBLE = "f";

/** Coloca en un hueco a quien llegue: una pareja fija, o quien gane o pierda un partido anterior */
type Fuente = (partido: Partido, lado: Lado) => void;

/**
 * Doble eliminación: hace falta perder dos veces para quedar fuera. Quien
 * pierde en el cuadro de ganadores baja al de perdedores, y las campeonas de
 * los dos cuadros juegan una final a partido único.
 *
 * El cuadro de perdedores solo tiene partidos que se juegan: donde no llega
 * rival (por las exenciones de la primera ronda), la pareja avanza de hueco.
 *
 * @param repesca parejas que entran directamente al cuadro de perdedores, de
 *   mejor a peor (las no clasificadas de los grupos): quedan fuera a la primera
 */
export const generarCuadroDoble = (
  parejas: string[],
  { repesca = [] }: { repesca?: string[] } = {}
): Partido[] => {
  const ganadores: Partido[] = generarCuadro(parejas).map((p) => ({ ...p, cuadro: "ganadores" }));
  const rondas = Math.max(...ganadores.map((p) => p.ronda));
  const perdedores: Partido[] = [];
  let ronda = 1;

  const cruzar = (a: Fuente | null, b: Fuente | null): Fuente | null => {
    if (!a || !b) return a ?? b;
    const p: Partido = {
      ...base,
      juegos: [],
      id: `p-r${ronda}-${perdedores.filter((x) => x.ronda === ronda).length}`,
      fase: "cuadro",
      cuadro: "perdedores",
      ronda,
      posicion: perdedores.filter((x) => x.ronda === ronda).length,
      parejaA: null,
      parejaB: null,
    };
    perdedores.push(p);
    a(p, "A");
    b(p, "B");
    return (q, lado) => (p.siguienteGanador = { partido: q.id, lado });
  };
  /** Una tanda de cruces; la ronda solo avanza si de ella sale algún partido */
  const tanda = (cruces: () => (Fuente | null)[]) => {
    const fuentes = cruces();
    if (perdedores.some((p) => p.ronda === ronda)) ronda++;
    return fuentes;
  };

  // La repesca llena tantos huecos como parejas bajan de la primera ronda (o el doble, el cuádruple…)
  let huecos = 2 ** (rondas - 1);
  while (huecos < repesca.length) huecos *= 2;
  let vivos: (Fuente | null)[] = siembra(huecos).map((s) => {
    const pareja = repesca[s - 1];
    return pareja ? (p, lado) => (p[slot(lado)] = pareja) : null;
  });

  for (let r = 1; r <= rondas; r++) {
    const caen: (Fuente | null)[] = ganadores
      .filter((p) => p.ronda === r)
      // Una exención no deja perdedora
      .map((p) => (p.estado === "finalizado" ? null : (q, lado) => (p.siguientePerdedor = { partido: q.id, lado })));
    // En rondas alternas entran del revés: así tardan en reencontrarse con quien ya jugaron
    if (r % 2 === 0) caen.reverse();

    while (vivos.length > caen.length) {
      vivos = tanda(() => vivos.flatMap((v, i) => (i % 2 ? [] : [cruzar(v, vivos[i + 1])])));
    }
    vivos = tanda(() => vivos.map((v, i) => cruzar(v, caen[i])));
  }

  const final: Partido = {
    ...base,
    juegos: [],
    id: ID_FINAL_DOBLE,
    fase: "cuadro",
    cuadro: "final",
    ronda: Math.max(rondas, ronda - 1) + 1,
    posicion: 0,
    parejaA: null,
    parejaB: null,
  };
  ganadores.find((p) => p.ronda === rondas)!.siguienteGanador = { partido: final.id, lado: "A" };
  vivos[0]!(final, "B");

  return [...ganadores, ...perdedores, final];
};

/**
 * A qué se juega un partido según dónde cae: grupos, rondas previas,
 * semifinales o final. El tercer puesto se juega como las semifinales.
 */
export const formatoDePartido = (
  p: Pick<Partido, "id" | "fase" | "ronda" | "cuadro" | "siguienteGanador">,
  partidos: Pick<Partido, "fase" | "ronda">[],
  f: Formatos
): Formato => {
  if (p.fase === "grupos") return f.grupos ?? f.cuadro;
  // Doble eliminación: la gran final, y las finales de cada cuadro como semifinales
  if (p.cuadro === "final") return f.final ?? f.cuadro;
  if (p.cuadro) return (p.siguienteGanador?.partido === ID_FINAL_DOBLE ? f.semifinal : null) ?? f.cuadro;
  const rondas = Math.max(...partidos.filter((x) => x.fase === "cuadro").map((x) => x.ronda));
  // El tercer puesto comparte ronda con la final: se mira antes
  if (p.id === "c-3" || p.ronda === rondas - 1) return f.semifinal ?? f.cuadro;
  return (p.ronda === rondas ? f.final : null) ?? f.cuadro;
};

/** Si el partido decide el torneo: la gran final de la doble eliminación o la última ronda del cuadro (no el tercer puesto) */
export const esFinal = (
  p: Pick<Partido, "id" | "fase" | "ronda" | "cuadro">,
  partidos: Pick<Partido, "fase" | "ronda">[]
) => {
  if (p.fase !== "cuadro") return false;
  if (p.cuadro) return p.cuadro === "final";
  return p.id !== "c-3" && p.ronda === Math.max(...partidos.filter((x) => x.fase === "cuadro").map((x) => x.ronda));
};

export const validarJuegos = (juegos: Juego[], { golesPorJuego, mejorDe }: Formato): Lado => {
  const necesarios = Math.ceil(mejorDe / 2);
  let a = 0;
  let b = 0;
  for (const j of juegos) {
    const [max, min] = j.a > j.b ? [j.a, j.b] : [j.b, j.a];
    if (
      !Number.isInteger(j.a) ||
      !Number.isInteger(j.b) ||
      min < 0 ||
      max !== golesPorJuego ||
      min === max
    ) {
      throw new Error(`Cada juego lo gana quien llega a ${golesPorJuego} goles`);
    }
    // Un juego después de que alguien ya haya ganado el partido
    if (a === necesarios || b === necesarios) throw new Error("Sobran juegos");
    if (j.a > j.b) a++;
    else b++;
  }
  if (a !== necesarios && b !== necesarios) throw new Error("Faltan juegos");
  return a > b ? "A" : "B";
};

/**
 * Guarda el resultado de un partido y mueve a ganador (y perdedor, si tiene
 * destino) al partido siguiente. Sirve también para corregir un resultado,
 * mientras los partidos siguientes no hayan empezado.
 */
export const aplicarResultado = (
  partidos: Partido[],
  partidoId: string,
  juegos: Juego[],
  formato: Formato,
  ahora: number
): Partido[] => {
  const ps = structuredClone(partidos);
  const p = buscar(ps, partidoId);
  if (!p.parejaA || !p.parejaB) throw new Error("Al partido le falta una pareja");
  const ganador = p[slot(validarJuegos(juegos, formato))]!;

  if (p.estado === "finalizado") {
    for (const d of [p.siguienteGanador, p.siguientePerdedor]) {
      const siguiente = d && buscar(ps, d.partido).estado;
      if (siguiente && siguiente !== "pendiente" && siguiente !== "llamado") {
        throw new Error("El partido siguiente ya ha empezado: no se puede corregir");
      }
    }
  }
  cerrar(ps, p, ganador, juegos, ahora);
  return ps;
};

/** Retira una pareja: pierde todo lo que le quedaba por jugar */
export const retirarPareja = (
  partidos: Partido[],
  pareja: string,
  ahora: number
): Partido[] => {
  const ps = structuredClone(partidos);
  for (const p of ps) {
    if (p.estado !== "finalizado" && (p.parejaA === pareja || p.parejaB === pareja)) {
      darPorPerdido(ps, p, pareja, ahora);
    }
  }
  return ps;
};

/** Una pareja no se presenta a un partido: lo pierde, pero sigue en el torneo */
export const noPresentado = (
  partidos: Partido[],
  partidoId: string,
  pareja: string,
  ahora: number
): Partido[] => {
  const ps = structuredClone(partidos);
  const p = buscar(ps, partidoId);
  const rival = p.parejaA === pareja ? p.parejaB : p.parejaB === pareja ? p.parejaA : null;
  if (!rival) throw new Error("Esa pareja no juega este partido o aún no tiene rival");
  cerrar(ps, p, rival, [], ahora);
  return ps;
};

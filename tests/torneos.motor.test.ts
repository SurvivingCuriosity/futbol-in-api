import { aplicarResultado, esFinal, formatoDePartido, generarCuadro, generarCuadroDoble, noPresentado, ordenarClasificados, retirarPareja } from "@/modules/Torneos/motor/cuadro";
import { clasificarGrupo, generarGrupos } from "@/modules/Torneos/motor/grupos";
import { asignarMesas } from "@/modules/Torneos/motor/mesas";
import { Formato, Juego, Partido } from "@/modules/Torneos/motor/tipos";
import { describe, expect, it } from "vitest";

const parejas = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}` }));

/** Generador determinista para que los sorteos de los tests sean repetibles */
const azarFijo = (semilla = 1) => () => {
  semilla = (semilla * 1103515245 + 12345) % 2147483648;
  return semilla / 2147483648;
};

const jugar = (p: Partido, juegos: Juego[]): Partido => {
  const a = juegos.filter((j) => j.a > j.b).length;
  return {
    ...p,
    juegos,
    estado: "finalizado",
    ganador: a > juegos.length - a ? p.parejaA : p.parejaB,
  };
};

describe("generarGrupos", () => {
  it("reparte las parejas en grupos cuyo tamaño difiere como mucho en 1", () => {
    const { grupos } = generarGrupos(parejas(14), 4, azarFijo());
    expect(grupos.map((g) => g.length).sort()).toEqual([3, 3, 4, 4]);
    expect(new Set(grupos.flat()).size).toBe(14);
  });

  it("pone cada cabeza de serie en un grupo distinto", () => {
    const lista = parejas(16).map((p, i) =>
      i < 4 ? { ...p, cabezaDeSerie: i + 1 } : p
    );
    const { grupos } = generarGrupos(lista, 4, azarFijo());
    for (const g of grupos) {
      expect(g.filter((id) => ["p1", "p2", "p3", "p4"].includes(id))).toHaveLength(1);
    }
  });

  it("enfrenta a cada pareja con todas las de su grupo exactamente una vez", () => {
    const { grupos, partidos } = generarGrupos(parejas(9), 2, azarFijo());
    grupos.forEach((g, n) => {
      const cruces = partidos
        .filter((p) => p.grupo === n)
        .map((p) => [p.parejaA, p.parejaB].sort().join("-"));
      expect(cruces).toHaveLength((g.length * (g.length - 1)) / 2);
      expect(new Set(cruces).size).toBe(cruces.length);
      for (const p of partidos.filter((p) => p.grupo === n)) {
        expect(g).toContain(p.parejaA);
        expect(g).toContain(p.parejaB);
      }
    });
  });

  it("no hace jugar a una pareja dos veces en la misma ronda", () => {
    const { partidos } = generarGrupos(parejas(10), 2, azarFijo());
    const vistos = new Set<string>();
    for (const p of partidos) {
      for (const id of [p.parejaA, p.parejaB]) {
        const clave = `${p.grupo}-${p.ronda}-${id}`;
        expect(vistos.has(clave)).toBe(false);
        vistos.add(clave);
      }
    }
  });

  it("da identificadores únicos y deja los partidos pendientes y sin mesa", () => {
    const { partidos } = generarGrupos(parejas(8), 2, azarFijo());
    expect(new Set(partidos.map((p) => p.id)).size).toBe(partidos.length);
    expect(partidos.every((p) => p.estado === "pendiente" && p.mesa === null)).toBe(true);
  });

  it("rechaza más grupos que parejas por grupo jugables", () => {
    expect(() => generarGrupos(parejas(3), 2, azarFijo())).toThrow();
  });
});

describe("clasificarGrupo", () => {
  const grupo = (ids: string[], resultados: Record<string, Juego[]>) => {
    const { partidos } = generarGrupos(ids.map((id) => ({ id })), 1, azarFijo());
    return partidos.map((p) => {
      const directo = resultados[`${p.parejaA}-${p.parejaB}`];
      const inverso = resultados[`${p.parejaB}-${p.parejaA}`];
      if (directo) return jugar(p, directo);
      if (inverso) return jugar(p, inverso.map((j) => ({ a: j.b, b: j.a })));
      return p;
    });
  };
  const orden = (ids: string[], r: Record<string, Juego[]>) =>
    clasificarGrupo(ids, grupo(ids, r)).map((f) => f.pareja);

  it("ordena por partidos ganados", () => {
    expect(
      orden(["x", "y", "z"], {
        "x-y": [{ a: 7, b: 0 }],
        "x-z": [{ a: 7, b: 0 }],
        "y-z": [{ a: 0, b: 7 }],
      })
    ).toEqual(["x", "z", "y"]);
  });

  it("cuenta jugados, ganados, perdidos y goles sumando todos los juegos", () => {
    const filas = clasificarGrupo(
      ["x", "y"],
      grupo(["x", "y"], { "x-y": [{ a: 7, b: 3 }, { a: 5, b: 7 }, { a: 7, b: 6 }] })
    );
    expect(filas[0]).toEqual({
      pareja: "x", jugados: 1, ganados: 1, perdidos: 0, golesFavor: 19, golesContra: 16,
    });
    expect(filas[1]).toMatchObject({ pareja: "y", ganados: 0, perdidos: 1, golesFavor: 16 });
  });

  it("entre dos empatadas pasa delante la que ganó el enfrentamiento directo", () => {
    // w e y ganan 2; y tiene mucha mejor diferencia de goles, pero w le ganó.
    // x y z ganan 1; z tiene mejor diferencia, pero x le ganó.
    expect(
      orden(["w", "x", "y", "z"], {
        "w-x": [{ a: 7, b: 6 }],
        "w-y": [{ a: 7, b: 6 }],
        "z-w": [{ a: 7, b: 0 }],
        "y-z": [{ a: 7, b: 0 }],
        "y-x": [{ a: 7, b: 0 }],
        "x-z": [{ a: 7, b: 6 }],
      })
    ).toEqual(["w", "y", "x", "z"]);
  });

  it("en un triple empate circular decide la diferencia de goles", () => {
    expect(
      orden(["x", "y", "z"], {
        "x-y": [{ a: 7, b: 6 }],
        "y-z": [{ a: 7, b: 0 }],
        "z-x": [{ a: 7, b: 5 }],
      })
    ).toEqual(["y", "x", "z"]); // y +6, x -1, z -5
  });

  it("con la misma diferencia decide los goles a favor", () => {
    expect(
      orden(["x", "y", "z"], {
        "x-y": [{ a: 7, b: 5 }, { a: 5, b: 7 }, { a: 7, b: 5 }],
        "y-z": [{ a: 7, b: 6 }, { a: 6, b: 7 }, { a: 7, b: 5 }],
        "z-x": [{ a: 7, b: 5 }],
      })
    ).toEqual(["y", "z", "x"]); // todas con diferencia 0; goles a favor: y 37, z 25, x 24
  });

  it("ignora los partidos sin terminar", () => {
    const filas = clasificarGrupo(["x", "y", "z"], grupo(["x", "y", "z"], {}));
    expect(filas.every((f) => f.jugados === 0)).toBe(true);
    expect(filas.map((f) => f.pareja)).toEqual(["x", "y", "z"]);
  });
});

describe("ordenarClasificados", () => {
  it("pone primero a los primeros de grupo y después a los segundos", () => {
    const orden = ordenarClasificados([["a1", "a2", "a3"], ["b1", "b2", "b3"]], 2);
    expect(orden.slice(0, 2)).toEqual(["a1", "b1"]);
    expect(orden.slice(2).sort()).toEqual(["a2", "b2"]);
  });

  it("evita que primero y segundo del mismo grupo se crucen en la primera ronda", () => {
    const grupos = ["a", "b", "c", "d"].map((g) => [`${g}1`, `${g}2`]);
    const cuadro = generarCuadro(ordenarClasificados(grupos, 2));
    for (const p of cuadro.filter((p) => p.ronda === 1)) {
      expect(p.parejaA![0]).not.toBe(p.parejaB![0]);
    }
  });
});

describe("generarCuadro", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);

  it("con 8 parejas cruza 1ª-8ª, 4ª-5ª, 2ª-7ª y 3ª-6ª", () => {
    const r1 = generarCuadro(ids(8))
      .filter((p) => p.ronda === 1)
      .map((p) => [p.parejaA, p.parejaB]);
    expect(r1).toEqual([["s1", "s8"], ["s4", "s5"], ["s2", "s7"], ["s3", "s6"]]);
  });

  it("mantiene a las dos mejores en mitades opuestas del cuadro", () => {
    const r1 = generarCuadro(ids(16)).filter((p) => p.ronda === 1);
    const mitad = (id: string) =>
      r1.findIndex((p) => p.parejaA === id || p.parejaB === id) < 4 ? 0 : 1;
    expect(mitad("s1")).not.toBe(mitad("s2"));
  });

  it("da las exenciones a las mejores clasificadas y las pasa de ronda", () => {
    const cuadro = generarCuadro(ids(5)); // cuadro de 8: 3 exenciones
    const exentos = cuadro.filter((p) => p.ronda === 1 && p.parejaB === null);
    expect(exentos.map((p) => p.ganador).sort()).toEqual(["s1", "s2", "s3"]);
    expect(exentos.every((p) => p.estado === "finalizado")).toBe(true);
    const r2 = cuadro.filter((p) => p.ronda === 2).flatMap((p) => [p.parejaA, p.parejaB]);
    expect(r2.filter(Boolean).sort()).toEqual(["s1", "s2", "s3"]);
  });

  it("no crea el partido por el tercer puesto si no se pide", () => {
    expect(generarCuadro(ids(8))).toHaveLength(7);
  });

  it("con tercer puesto envía allí a los perdedores de semifinales", () => {
    const cuadro = generarCuadro(ids(8), { tercerPuesto: true });
    expect(cuadro).toHaveLength(8);
    const semis = cuadro.filter((p) => p.ronda === 2);
    const destinos = semis.map((p) => p.siguientePerdedor);
    expect(new Set(destinos.map((d) => d!.partido)).size).toBe(1);
    expect(destinos.map((d) => d!.lado).sort()).toEqual(["A", "B"]);
    expect(cuadro.some((p) => p.id === destinos[0]!.partido)).toBe(true);
  });

  it("con 2 parejas es solo la final", () => {
    const cuadro = generarCuadro(ids(2), { tercerPuesto: true });
    expect(cuadro).toHaveLength(1);
    expect(cuadro[0].siguienteGanador).toBeUndefined();
  });

  it("rechaza menos de 2 parejas", () => {
    expect(() => generarCuadro(ids(1))).toThrow();
  });
});

describe("aplicarResultado", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);
  const f1: Formato = { golesPorJuego: 7, mejorDe: 1 };
  const f3: Formato = { golesPorJuego: 7, mejorDe: 3 };
  const por = (ps: Partido[], id: string) => ps.find((p) => p.id === id)!;

  it("guarda el resultado y pasa al ganador al lado que le toca del siguiente partido", () => {
    const cuadro = generarCuadro(ids(4));
    const [m1, m2] = cuadro.filter((p) => p.ronda === 1);
    let ps = aplicarResultado(cuadro, m1.id, [{ a: 7, b: 3 }], f1, 1000);
    ps = aplicarResultado(ps, m2.id, [{ a: 2, b: 7 }], f1, 2000);
    const final = ps.find((p) => p.ronda === 2)!;
    expect(por(ps, m1.id)).toMatchObject({ estado: "finalizado", ganador: "s1", terminadoEn: 1000 });
    expect([final.parejaA, final.parejaB]).toEqual(["s1", "s3"]);
  });

  it("no modifica la lista que recibe", () => {
    const cuadro = generarCuadro(ids(4));
    const copia = structuredClone(cuadro);
    aplicarResultado(cuadro, cuadro[0].id, [{ a: 7, b: 3 }], f1, 0);
    expect(cuadro).toEqual(copia);
  });

  it("envía a los perdedores de semifinales al tercer puesto", () => {
    let ps = generarCuadro(ids(4), { tercerPuesto: true });
    for (const m of ps.filter((p) => p.ronda === 1)) {
      ps = aplicarResultado(ps, m.id, [{ a: 7, b: 0 }], f1, 0);
    }
    const tercero = ps.find((p) => p.siguienteGanador === undefined && p.posicion === 1)!;
    expect([tercero.parejaA, tercero.parejaB].sort()).toEqual(["s3", "s4"]);
  });

  it.each([
    ["nadie llega a los goles del juego", [{ a: 6, b: 3 }], f1],
    ["los dos llegan a los goles del juego", [{ a: 7, b: 7 }], f1],
    ["un marcador pasa de los goles del juego", [{ a: 8, b: 3 }], f1],
    ["goles negativos", [{ a: 7, b: -1 }], f1],
    ["faltan juegos para ganar al mejor de 3", [{ a: 7, b: 3 }], f3],
    ["sobra un juego tras ganar 2-0", [{ a: 7, b: 3 }, { a: 7, b: 1 }, { a: 7, b: 2 }], f3],
    ["sin juegos", [], f1],
  ])("rechaza el resultado si %s", (_, juegos, formato) => {
    const cuadro = generarCuadro(ids(4));
    expect(() => aplicarResultado(cuadro, cuadro[0].id, juegos, formato, 0)).toThrow();
  });

  it("acepta un 2-1 al mejor de 3", () => {
    const cuadro = generarCuadro(ids(2));
    const ps = aplicarResultado(
      cuadro, cuadro[0].id, [{ a: 7, b: 3 }, { a: 4, b: 7 }, { a: 5, b: 7 }], f3, 0
    );
    expect(ps[0].ganador).toBe("s2");
  });

  it("rechaza un partido al que aún le falta una pareja", () => {
    const cuadro = generarCuadro(ids(4));
    const final = cuadro.find((p) => p.ronda === 2)!;
    expect(() => aplicarResultado(cuadro, final.id, [{ a: 7, b: 3 }], f1, 0)).toThrow();
  });

  it("al corregir un resultado cambia a quien pasó de ronda", () => {
    const cuadro = generarCuadro(ids(4));
    const m1 = cuadro[0];
    let ps = aplicarResultado(cuadro, m1.id, [{ a: 7, b: 3 }], f1, 0);
    ps = aplicarResultado(ps, m1.id, [{ a: 3, b: 7 }], f1, 0);
    expect(ps.find((p) => p.ronda === 2)!.parejaA).toBe("s4");
  });

  it("deja corregir si el siguiente partido está llamado pero sin empezar", () => {
    let ps = generarCuadro(ids(4));
    ps = aplicarResultado(ps, "c-r1-0", [{ a: 7, b: 3 }], f1, 0);
    ps = aplicarResultado(ps, "c-r1-1", [{ a: 7, b: 3 }], f1, 0);
    ps = asignarMesas(ps, { mesas: [1], ahora: 0 });
    ps = aplicarResultado(ps, "c-r1-0", [{ a: 3, b: 7 }], f1, 0);
    expect(ps.find((p) => p.ronda === 2)).toMatchObject({ parejaA: "s4", estado: "llamado" });
  });

  it("no deja corregir si el siguiente partido ya se jugó", () => {
    let ps = generarCuadro(ids(4));
    const [m1, m2] = ps.filter((p) => p.ronda === 1);
    ps = aplicarResultado(ps, m1.id, [{ a: 7, b: 3 }], f1, 0);
    ps = aplicarResultado(ps, m2.id, [{ a: 7, b: 3 }], f1, 0);
    ps = aplicarResultado(ps, ps.find((p) => p.ronda === 2)!.id, [{ a: 7, b: 3 }], f1, 0);
    expect(() => aplicarResultado(ps, m1.id, [{ a: 3, b: 7 }], f1, 0)).toThrow();
  });
});

describe("retirarPareja", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);

  it("en grupos da por perdidos sus partidos pendientes y respeta los jugados", () => {
    const { partidos } = generarGrupos(parejas(4), 1, azarFijo());
    const jugado = partidos.find((p) => p.parejaA === "p1" || p.parejaB === "p1")!;
    const antes = partidos.map((p) => (p === jugado ? jugar(p, [{ a: 7, b: 0 }]) : p));
    const ps = retirarPareja(antes, "p1", 500);
    const suyos = ps.filter((p) => p.parejaA === "p1" || p.parejaB === "p1");
    expect(suyos).toHaveLength(3);
    expect(suyos.every((p) => p.estado === "finalizado")).toBe(true);
    expect(suyos.filter((p) => p.ganador !== "p1")).toHaveLength(
      jugado.parejaA === "p1" ? 2 : 3
    );
    expect(ps.find((p) => p.id === jugado.id)).toEqual(antes.find((p) => p.id === jugado.id));
  });

  it("en el cuadro pasa de ronda al rival", () => {
    const ps = retirarPareja(generarCuadro(ids(4)), "s1", 0);
    expect(ps.find((p) => p.ronda === 2)!.parejaA).toBe("s4");
  });

  it("si su rival aún no se conoce, el que llegue pasa sin jugar", () => {
    const f1: Formato = { golesPorJuego: 7, mejorDe: 1 };
    let ps = generarCuadro(ids(8));
    const [m1, m2] = ps.filter((p) => p.ronda === 1);
    ps = aplicarResultado(ps, m1.id, [{ a: 7, b: 0 }], f1, 0); // s1 a semifinales
    ps = retirarPareja(ps, "s1", 0);
    ps = aplicarResultado(ps, m2.id, [{ a: 7, b: 0 }], f1, 0); // llega s4
    const semi = ps.find((p) => p.ronda === 2 && p.posicion === 0)!;
    expect(semi).toMatchObject({ estado: "finalizado", ganador: "s4" });
    expect(ps.find((p) => p.ronda === 3)!.parejaA).toBe("s4");
  });
});

describe("esFinal", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);
  it("en eliminatoria directa es el partido de la última ronda, no el tercer puesto ni las semifinales", () => {
    const ps = generarCuadro(ids(8), { tercerPuesto: true });
    const finales = ps.filter((p) => esFinal(p, ps));
    expect(finales).toHaveLength(1);
    expect(finales[0].id).not.toBe("c-3");
    expect(finales[0].ronda).toBe(Math.max(...ps.map((p) => p.ronda)));
  });
  it("en doble eliminación solo es la gran final, y en grupos ninguno", () => {
    const ps = generarCuadroDoble(ids(8));
    expect(ps.filter((p) => esFinal(p, ps)).map((p) => p.cuadro)).toEqual(["final"]);
    expect(esFinal({ id: "g-1", fase: "grupos", ronda: 3 }, [{ fase: "grupos", ronda: 3 }])).toBe(false);
  });
});

describe("asignarMesas", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);
  const f1: Formato = { golesPorJuego: 7, mejorDe: 1 };
  const llamados = (ps: Partido[]) => ps.filter((p) => p.estado === "llamado");

  it("llama a los primeros partidos jugables, uno por mesa libre", () => {
    const ps = asignarMesas(generarCuadro(ids(8)), { mesas: [1, 2], ahora: 0 });
    expect(llamados(ps).map((p) => [p.id, p.mesa])).toEqual([["c-r1-0", 1], ["c-r1-1", 2]]);
  });

  it("no usa una mesa ocupada por un partido llamado o en juego", () => {
    let ps = asignarMesas(generarCuadro(ids(8)), { mesas: [1], ahora: 0 });
    ps = ps.map((p) => (p.mesa === 1 ? { ...p, estado: "en_juego" as const } : p));
    ps = asignarMesas(ps, { mesas: [1, 2], ahora: 0 });
    expect(llamados(ps).map((p) => p.mesa)).toEqual([2]);
  });

  it("libera la mesa cuando el partido termina", () => {
    let ps = asignarMesas(generarCuadro(ids(8)), { mesas: [1], ahora: 0 });
    ps = aplicarResultado(ps, "c-r1-0", [{ a: 7, b: 0 }], f1, 0);
    ps = asignarMesas(ps, { mesas: [1], ahora: 0 });
    expect(llamados(ps).map((p) => [p.id, p.mesa])).toEqual([["c-r1-1", 1]]);
  });

  it("no llama a una pareja a dos mesas a la vez", () => {
    const { partidos } = generarGrupos(parejas(3), 1, azarFijo());
    const ps = asignarMesas(partidos, { mesas: [1, 2, 3], ahora: 0 });
    expect(llamados(ps)).toHaveLength(1);
  });

  it("no llama un partido al que le falta una pareja", () => {
    const ps = asignarMesas(generarCuadro(ids(2)).map((p) => ({ ...p, parejaB: null })), {
      mesas: [1],
      ahora: 0,
    });
    expect(llamados(ps)).toHaveLength(0);
  });

  it("juega antes las rondas anteriores", () => {
    let ps = generarCuadro(ids(4));
    ps = aplicarResultado(ps, "c-r1-0", [{ a: 7, b: 0 }], f1, 0);
    ps = aplicarResultado(ps, "c-r1-1", [{ a: 7, b: 0 }], f1, 0);
    const { partidos } = generarGrupos(parejas(2), 1, azarFijo());
    const mezcla = asignarMesas([...ps, ...partidos], { mesas: [1], ahora: 0 });
    expect(llamados(mezcla)[0].fase).toBe("grupos");
  });

  it("usa solo las mesas permitidas en cada fase", () => {
    const ps = asignarMesas(generarCuadro(ids(8)), {
      mesas: [1, 2, 3],
      permitidas: { cuadro: [3] },
      ahora: 0,
    });
    expect(llamados(ps).map((p) => p.mesa)).toEqual([3]);
  });

  it("respeta el descanso mínimo de quien acaba de jugar", () => {
    let ps = generarCuadro(ids(4));
    ps = aplicarResultado(ps, "c-r1-0", [{ a: 7, b: 0 }], f1, 1000);
    ps = aplicarResultado(ps, "c-r1-1", [{ a: 7, b: 0 }], f1, 1000);
    const opciones = { mesas: [1], descansoMs: 5000 };
    expect(llamados(asignarMesas(ps, { ...opciones, ahora: 5999 }))).toHaveLength(0);
    expect(llamados(asignarMesas(ps, { ...opciones, ahora: 6000 }))).toHaveLength(1);
  });
});

describe("torneo completo", () => {
  const f1: Formato = { golesPorJuego: 7, mejorDe: 1 };

  /** Juega todo lo pendiente llamando partidos a las mesas y comprobando que nada se solapa */
  const jugarTodo = (inicial: Partido[], mesas: number[]) => {
    let ps = inicial;
    for (let vuelta = 0; ps.some((p) => p.estado !== "finalizado"); vuelta++) {
      expect(vuelta).toBeLessThan(10_000); // si no avanza, el torneo está atascado
      ps = asignarMesas(ps, { mesas, ahora: vuelta });
      const activos = ps.filter((p) => p.estado === "llamado");
      expect(activos.length).toBeGreaterThan(0);
      const ocupadas = activos.map((p) => p.mesa);
      const jugando = activos.flatMap((p) => [p.parejaA, p.parejaB]);
      expect(new Set(ocupadas).size).toBe(ocupadas.length);
      expect(new Set(jugando).size).toBe(jugando.length);
      for (const p of activos) {
        ps = aplicarResultado(ps, p.id, [{ a: 7, b: vuelta % 7 }], f1, vuelta);
      }
    }
    return ps;
  };

  it.each(Array.from({ length: 31 }, (_, i) => i + 2))(
    "eliminatoria directa de %i parejas: termina con una campeona",
    (n) => {
      const ids = parejas(n).map((p) => p.id);
      const ps = jugarTodo(generarCuadro(ids, { tercerPuesto: true }), [1, 2]);
      const final = ps.find((p) => p.fase === "cuadro" && !p.siguienteGanador && p.posicion === 0)!;
      expect(ids).toContain(final.ganador);
      // Cada pareja pierde como mucho una vez, salvo las del tercer puesto
      const jugados = ps.filter((p) => p.juegos.length > 0);
      expect(jugados).toHaveLength(n - 1 + (n >= 4 ? 1 : 0));
    }
  );

  it("200 parejas: grupos de 4 y cuadro con las 2 primeras de cada grupo en 25 mesas", () => {
    const mesas = Array.from({ length: 25 }, (_, i) => i + 1);
    const { grupos, partidos } = generarGrupos(parejas(200), 50, azarFijo(7));
    const fase1 = jugarTodo(partidos, mesas);
    expect(fase1).toHaveLength(50 * 6);

    const tablas = grupos.map((g, n) =>
      clasificarGrupo(g, fase1.filter((p) => p.grupo === n)).map((f) => f.pareja)
    );
    const clasificados = ordenarClasificados(tablas, 2);
    expect(new Set(clasificados).size).toBe(100);

    const fase2 = jugarTodo(generarCuadro(clasificados), mesas);
    const final = fase2.find((p) => !p.siguienteGanador)!;
    expect(clasificados).toContain(final.ganador);
    expect(fase2.filter((p) => p.juegos.length > 0)).toHaveLength(99);
  });
});

describe("noPresentado", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);

  it("da el partido al rival sin goles y lo pasa de ronda", () => {
    const ps = noPresentado(generarCuadro(ids(4)), "c-r1-0", "s1", 700);
    expect(ps[0]).toMatchObject({ estado: "finalizado", ganador: "s4", juegos: [], terminadoEn: 700 });
    expect(ps.find((p) => p.ronda === 2)!.parejaA).toBe("s4");
  });

  it("a diferencia de una retirada, la ausente sí puede jugar el tercer puesto", () => {
    let ps = noPresentado(generarCuadro(ids(4), { tercerPuesto: true }), "c-r1-0", "s1", 0);
    ps = aplicarResultado(ps, "c-r1-1", [{ a: 7, b: 0 }], { golesPorJuego: 7, mejorDe: 1 }, 0);
    expect(ps.find((p) => p.id === "c-3")).toMatchObject({
      estado: "pendiente", parejaA: "s1", parejaB: "s3",
    });
  });

  it("rechaza una pareja que no juega ese partido o un partido sin rival", () => {
    const cuadro = generarCuadro(ids(4));
    expect(() => noPresentado(cuadro, "c-r1-0", "s2", 0)).toThrow();
    expect(() => noPresentado(cuadro, "c-r2-0", "s1", 0)).toThrow();
  });
});

describe("formatoDePartido", () => {
  const grupos: Formato = { golesPorJuego: 5, mejorDe: 1 };
  const cuadro: Formato = { golesPorJuego: 7, mejorDe: 1 };
  const semifinal: Formato = { golesPorJuego: 7, mejorDe: 3 };
  const final: Formato = { golesPorJuego: 9, mejorDe: 5 };
  const todos = { grupos, cuadro, semifinal, final };
  const de = (n: number, formatos: Parameters<typeof formatoDePartido>[2], tercerPuesto = true) => {
    const ps = generarCuadro(parejas(n).map((p) => p.id), { tercerPuesto });
    return (id: string) => formatoDePartido(ps.find((p) => p.id === id)!, ps, formatos);
  };

  it("en un cuadro de 8, cuartos van con el formato general, semifinales y final con el suyo", () => {
    const f = de(8, todos);
    expect(f("c-r1-0")).toEqual(cuadro);
    expect(f("c-r2-1")).toEqual(semifinal);
    expect(f("c-r3-0")).toEqual(final);
  });

  it("el tercer puesto se juega como las semifinales", () => {
    expect(de(8, todos)("c-3")).toEqual(semifinal);
  });

  it("sin formato propio, semifinales y final van como el resto del cuadro", () => {
    const f = de(8, { cuadro });
    expect(f("c-r2-0")).toEqual(cuadro);
    expect(f("c-r3-0")).toEqual(cuadro);
    expect(f("c-3")).toEqual(cuadro);
  });

  it("con solo la final distinta, las semifinales siguen el formato general", () => {
    const f = de(4, { cuadro, final });
    expect(f("c-r1-0")).toEqual(cuadro);
    expect(f("c-r2-0")).toEqual(final);
  });

  it("con 2 parejas el único partido es la final", () => {
    expect(de(2, todos, false)("c-r1-0")).toEqual(final);
  });

  it("con 4 parejas la primera ronda ya son semifinales", () => {
    expect(de(4, todos)("c-r1-1")).toEqual(semifinal);
  });

  it("los partidos de grupo usan el formato de grupos", () => {
    const { partidos } = generarGrupos(parejas(4), 1, azarFijo());
    expect(formatoDePartido(partidos[0], partidos, todos)).toEqual(grupos);
  });
});

describe("generarCuadroDoble", () => {
  const ids = (n: number, letra = "p") => Array.from({ length: n }, (_, i) => `${letra}${i + 1}`);
  const de = (ps: Partido[], cuadro: Partido["cuadro"]) => ps.filter((p) => p.cuadro === cuadro);

  /** Juega todo con ganadores al azar y devuelve los partidos jugados, en orden */
  const jugarAlAzar = (inicial: Partido[], azar: () => number) => {
    let ps = inicial;
    const jugados: Partido[] = [];
    for (;;) {
      const p = ps.find((x) => x.estado !== "finalizado" && x.parejaA && x.parejaB);
      if (!p) break;
      ps = aplicarResultado(ps, p.id, [azar() < 0.5 ? { a: 7, b: 0 } : { a: 0, b: 7 }], { golesPorJuego: 7, mejorDe: 1 }, 0);
      jugados.push(ps.find((x) => x.id === p.id)!);
    }
    expect(ps.filter((p) => p.estado !== "finalizado")).toEqual([]);
    return jugados;
  };
  const derrotas = (jugados: Partido[], pareja: string) =>
    jugados.filter((p) => (p.parejaA === pareja || p.parejaB === pareja) && p.ganador !== pareja).length;

  it("4 parejas: cuadro de ganadores, cuadro de perdedores y una final", () => {
    const ps = generarCuadroDoble(ids(4));
    expect(de(ps, "ganadores").map((p) => p.id)).toEqual(["c-r1-0", "c-r1-1", "c-r2-0"]);
    expect(de(ps, "perdedores").map((p) => p.id)).toEqual(["p-r1-0", "p-r2-0"]);
    expect(de(ps, "final").map((p) => p.id)).toEqual(["f"]);
    const por = Object.fromEntries(ps.map((p) => [p.id, p]));
    // Quien pierde en ganadores baja al cuadro de perdedores
    expect(por["c-r1-0"].siguientePerdedor).toEqual({ partido: "p-r1-0", lado: "A" });
    expect(por["c-r1-1"].siguientePerdedor).toEqual({ partido: "p-r1-0", lado: "B" });
    expect(por["c-r2-0"].siguientePerdedor).toEqual({ partido: "p-r2-0", lado: "B" });
    // A la final llegan la campeona de cada cuadro
    expect(por["c-r2-0"].siguienteGanador).toEqual({ partido: "f", lado: "A" });
    expect(por["p-r2-0"].siguienteGanador).toEqual({ partido: "f", lado: "B" });
    expect(por["f"].siguienteGanador).toBeUndefined();
  });

  it.each(Array.from({ length: 31 }, (_, i) => i + 2))(
    "%i parejas: 2n-2 partidos, y solo queda fuera quien pierde dos",
    (n) => {
      const jugados = jugarAlAzar(generarCuadroDoble(ids(n)), azarFijo(n));
      expect(jugados).toHaveLength(2 * n - 2);
      const final = jugados.at(-1)!;
      expect(final.id).toBe("f");
      expect(derrotas(jugados, final.ganador!)).toBeLessThanOrEqual(1);
      for (const id of ids(n)) {
        if (id !== final.parejaA && id !== final.parejaB) expect(derrotas(jugados, id)).toBe(2);
      }
    }
  );

  it("no hay partidos fantasma: todos los del cuadro de perdedores se juegan", () => {
    for (const n of [3, 5, 6, 7, 9, 11, 13, 21]) {
      const ps = generarCuadroDoble(ids(n));
      const jugados = jugarAlAzar(ps, azarFijo(n)).map((p) => p.id);
      expect(de(ps, "perdedores").map((p) => p.id).filter((id) => !jugados.includes(id))).toEqual([]);
    }
  });

  it.each([8, 16, 32])("%i parejas: nadie repite rival en las dos primeras rondas de perdedores", (n) => {
    for (let semilla = 1; semilla <= 20; semilla++) {
      const jugados = jugarAlAzar(generarCuadroDoble(ids(n)), azarFijo(semilla));
      const cruce = (p: Partido) => [p.parejaA, p.parejaB].sort().join("-");
      for (const p of jugados.filter((x) => x.cuadro === "perdedores" && x.ronda <= 2)) {
        expect(jugados.filter((x) => cruce(x) === cruce(p))).toHaveLength(1);
      }
    }
  });

  it("la final va después de todo lo demás", () => {
    const ps = generarCuadroDoble(ids(16));
    const final = ps.find((p) => p.id === "f")!;
    expect(final.ronda).toBeGreaterThan(Math.max(...ps.filter((p) => p !== final).map((p) => p.ronda)));
  });

  it.each([4, 8, 16])("con %i parejas, dos retiradas antes de empezar no vuelven a aparecer en ningún partido", (n) => {
    const todas = ids(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const ps = retirarPareja(retirarPareja(generarCuadroDoble(todas), todas[i], 0), todas[j], 0);
        const fuera = [todas[i], todas[j]];
        // Ningún partido por jugar las espera: o está cerrado, o su hueco está marcado como ausente
        const esperandolas = ps.filter(
          (p) => p.estado !== "finalizado" && ((fuera.includes(p.parejaA!) && p.ausente !== "A") || (fuera.includes(p.parejaB!) && p.ausente !== "B"))
        );
        expect(esperandolas.map((p) => `${todas[i]}+${todas[j]}: ${p.id}`)).toEqual([]);
        const jugados = jugarAlAzar(ps, azarFijo(i * n + j));
        expect(jugados.some((p) => fuera.includes(p.parejaA!) || fuera.includes(p.parejaB!))).toBe(false);
      }
    }
  });

  it("una retirada no atasca el cuadro", () => {
    const ps = retirarPareja(generarCuadroDoble(ids(8)), "p3", 0);
    const jugados = jugarAlAzar(ps, azarFijo(3));
    expect(jugados.at(-1)!.id).toBe("f");
    expect(jugados.some((p) => p.parejaA === "p3" || p.parejaB === "p3")).toBe(false);
  });

  describe("con repesca: las no clasificadas entran por el cuadro de perdedores", () => {
    it("juegan entre ellas antes de cruzarse con las que bajan de ganadores", () => {
      const ps = generarCuadroDoble(ids(4), { repesca: ids(4, "r") });
      const primera = de(ps, "perdedores").filter((p) => p.ronda === 1);
      // Las mejores de la repesca van por lados opuestos
      expect(primera.map((p) => [p.parejaA, p.parejaB])).toEqual([["r1", "r4"], ["r2", "r3"]]);
      expect(de(ps, "ganadores").flatMap((p) => [p.parejaA, p.parejaB])).not.toContain("r1");
    });

    it.each([
      [2, 1], [2, 2], [4, 1], [4, 3], [4, 4], [4, 8], [6, 5], [8, 8], [8, 13], [16, 16], [16, 48],
    ])("%i clasificadas y %i de repesca: una sola derrota deja fuera a las de repesca", (q, r) => {
      const jugados = jugarAlAzar(generarCuadroDoble(ids(q), { repesca: ids(r, "r") }), azarFijo(q + r));
      expect(jugados).toHaveLength(2 * q + r - 2);
      const final = jugados.at(-1)!;
      expect(final.id).toBe("f");
      for (const id of ids(r, "r")) {
        if (id !== final.ganador) expect(derrotas(jugados, id)).toBe(1);
      }
      for (const id of ids(q)) {
        if (id !== final.parejaA && id !== final.parejaB) expect(derrotas(jugados, id)).toBe(2);
      }
    });
  });
});

describe("formatoDePartido con doble eliminación", () => {
  const f = {
    cuadro: { golesPorJuego: 7, mejorDe: 1 as const },
    semifinal: { golesPorJuego: 7, mejorDe: 3 as const },
    final: { golesPorJuego: 10, mejorDe: 5 as const },
  };
  const ps = generarCuadroDoble(Array.from({ length: 8 }, (_, i) => `p${i + 1}`));
  const formato = (id: string) => formatoDePartido(ps.find((p) => p.id === id)!, ps, f);

  it("la gran final se juega con el formato de la final", () => {
    expect(formato("f")).toEqual(f.final);
  });
  it("las finales de cada cuadro se juegan como semifinales", () => {
    expect(formato("c-r3-0")).toEqual(f.semifinal);
    expect(formato("p-r4-0")).toEqual(f.semifinal);
  });
  it("el resto, con el formato del cuadro", () => {
    expect(formato("c-r2-0")).toEqual(f.cuadro);
    expect(formato("p-r1-0")).toEqual(f.cuadro);
    expect(formato("p-r3-0")).toEqual(f.cuadro);
  });
});

describe("pasosDe con doble eliminación", () => {
  it("quien espera en perdedores sabe de qué partido de ganadores baja su rival", async () => {
    const { pasosDe } = await import("@/modules/Torneos/motor/pasos");
    const f1: Formato = { golesPorJuego: 7, mejorDe: 1 };
    let ps = generarCuadroDoble(["p1", "p2", "p3", "p4"]);
    ps = aplicarResultado(ps, "c-r1-0", [{ a: 7, b: 0 }], f1, 0);
    // p4 perdió y espera en perdedores a quien pierda el p2-p3
    expect(pasosDe(ps, "p4")).toEqual([{ tipo: "espera", motivo: "rival", partido: "p-r1-0", entre: ["p2", "p3"] }]);
  });
});

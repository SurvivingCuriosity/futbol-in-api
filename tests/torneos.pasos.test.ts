import { pasosDe } from "@/modules/Torneos/motor/pasos";
import { Partido } from "@/modules/Torneos/motor/tipos";
import { describe, expect, it } from "vitest";

const partido = (id: string, extra: Partial<Partido> = {}): Partido => ({
  id, fase: "cuadro", ronda: 1, posicion: 0, parejaA: "yo", parejaB: "rival",
  estado: "pendiente", juegos: [], ganador: null, mesa: null, ...extra,
});

describe("pasosDe: lo que le toca hacer a una pareja", () => {
  it("llamada a una mesa: le toca jugar, contra quién y dónde", () => {
    expect(pasosDe([partido("c-1", { estado: "llamado", mesa: 2 })], "yo")).toEqual([
      { tipo: "te_toca", partido: "c-1", rival: "rival", mesa: 2 },
    ]);
  });

  it("con el partido en juego sigue siendo su turno", () => {
    expect(pasosDe([partido("c-1", { estado: "en_juego", mesa: 1 })], "yo")).toMatchObject([{ tipo: "te_toca", mesa: 1 }]);
  });

  it("el rival envió el resultado: tiene que confirmarlo, con sus goles primero", () => {
    const enviado = partido("c-1", { parejaA: "rival", parejaB: "yo", estado: "enviado", juegos: [{ a: 7, b: 3 }] });
    expect(pasosDe([enviado], "yo", { "c-1": "rival" })).toEqual([
      { tipo: "confirmar", partido: "c-1", rival: "rival", juegos: [{ a: 3, b: 7 }] },
    ]);
  });

  it("lo envió ella: espera a que el rival confirme", () => {
    const enviado = partido("c-1", { estado: "enviado", juegos: [{ a: 7, b: 3 }] });
    expect(pasosDe([enviado], "yo", { "c-1": "yo" })).toEqual([
      { tipo: "espera", motivo: "confirmacion", partido: "c-1", rival: "rival" },
    ]);
  });

  it("resultado rechazado: espera a quien organiza", () => {
    expect(pasosDe([partido("c-1", { estado: "disputa" })], "yo")).toEqual([
      { tipo: "espera", motivo: "disputa", partido: "c-1", rival: "rival" },
    ]);
  });

  it("rival conocido pero sin mesa: espera a que quede una libre", () => {
    expect(pasosDe([partido("c-1")], "yo")).toEqual([
      { tipo: "espera", motivo: "mesa", partido: "c-1", rival: "rival" },
    ]);
  });

  it("rival por decidir: espera al partido del que sale, y dice entre quiénes", () => {
    const ps = [
      partido("c-r1-0", { estado: "finalizado", ganador: "yo", siguienteGanador: { partido: "c-r2-0", lado: "A" } }),
      partido("c-r1-1", { posicion: 1, parejaA: "p3", parejaB: "p4", estado: "en_juego", mesa: 1, siguienteGanador: { partido: "c-r2-0", lado: "B" } }),
      partido("c-r2-0", { ronda: 2, parejaB: null }),
    ];
    expect(pasosDe(ps, "yo")).toEqual([
      { tipo: "espera", motivo: "rival", partido: "c-r2-0", entre: ["p3", "p4"] },
    ]);
  });

  it("si tampoco se sabe quién juega ese partido, espera sin nombres", () => {
    const ps = [
      partido("c-r2-1", { ronda: 2, posicion: 1, parejaA: null, parejaB: null, siguienteGanador: { partido: "c-r3-0", lado: "B" } }),
      partido("c-r3-0", { ronda: 3, parejaB: null }),
    ];
    expect(pasosDe(ps, "yo")).toEqual([{ tipo: "espera", motivo: "rival", partido: "c-r3-0", entre: [null, null] }]);
  });

  it("lo que pide algo va antes que esperar, y solo se espera por una cosa", () => {
    const ps = [
      partido("g0-0", { fase: "grupos", grupo: 0 }),
      partido("g0-1", { fase: "grupos", grupo: 0, parejaB: "p3", estado: "llamado", mesa: 1 }),
      partido("g0-2", { fase: "grupos", grupo: 0, parejaB: "p4", estado: "enviado", juegos: [{ a: 7, b: 0 }] }),
    ];
    expect(pasosDe(ps, "yo", { "g0-2": "p4" }).map((p) => p.tipo)).toEqual(["confirmar", "te_toca"]);
  });

  it("de varios partidos pendientes, espera por el primero", () => {
    const ps = [
      partido("g0-1", { fase: "grupos", grupo: 0, ronda: 2, parejaB: "p3" }),
      partido("g0-0", { fase: "grupos", grupo: 0, ronda: 1 }),
    ];
    expect(pasosDe(ps, "yo")).toMatchObject([{ motivo: "mesa", partido: "g0-0" }]);
  });

  it("jugados todos sus partidos de grupo y sin cuadro todavía: espera a que acaben los grupos", () => {
    const ps = [
      partido("g0-0", { fase: "grupos", grupo: 0, estado: "finalizado", ganador: "yo" }),
      partido("g1-0", { fase: "grupos", grupo: 1, parejaA: "p3", parejaB: "p4" }),
    ];
    expect(pasosDe(ps, "yo")).toEqual([{ tipo: "espera", motivo: "grupos" }]);
  });

  it("eliminada, o campeona, no tiene nada que hacer", () => {
    expect(pasosDe([partido("c-1", { estado: "finalizado", ganador: "rival" })], "yo")).toEqual([]);
    // Grupos terminados y cuadro abierto sin ella
    const ps = [
      partido("g0-0", { fase: "grupos", grupo: 0, estado: "finalizado", ganador: "rival" }),
      partido("c-1", { parejaA: "rival", parejaB: "p3" }),
    ];
    expect(pasosDe(ps, "yo")).toEqual([]);
  });

  it("los partidos ajenos no cuentan", () => {
    expect(pasosDe([partido("c-1", { parejaA: "p3", parejaB: "p4", estado: "llamado", mesa: 1 })], "yo")).toEqual([]);
  });
});

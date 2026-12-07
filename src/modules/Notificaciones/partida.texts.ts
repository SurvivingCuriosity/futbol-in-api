import { PartidaDoc } from "@/modules/Partidas/partida.model";
import { MadridTime } from "@/utils/madridTime";
import { TipoInicioPartida } from "futbol-in-core/enum";

type Text = { title: string; body: string };

const MAX_BODY = 120;
const truncate = (s: string) =>
  s.length > MAX_BODY ? `${s.slice(0, MAX_BODY - 1).trimEnd()}…` : s;

/** "Salamanca" a partir de "Salamanca, Salamanca" */
const municipio = (ciudad: string) => ciudad.split(",")[0].trim();

const when = (p: PartidaDoc, now: Date) => {
  if (p.tipoInicio === TipoInicioPartida.AHORA) return "ahora";
  if (p.tipoInicio === TipoInicioPartida.EN_30) return "en 30 min";
  return MadridTime.describeWhen(p.inicio, now);
};

const busca = (p: PartidaDoc) => {
  if (p.plazasBuscadas === null || p.plazasBuscadas === undefined) {
    return "busca gente para jugar";
  }
  return p.plazasBuscadas === 1
    ? "busca 1 jugador"
    : `busca ${p.plazasBuscadas} jugadores`;
};

const spotName = (p: PartidaDoc) => p.spot!.nombre;

/** Textos de las notificaciones de partidas. Aquí se cambia cualquier copy. */
export const PartidaTexts = {
  nuevaEnZona: (p: PartidaDoc, creador: string, now: Date): Text => ({
    title: `Partida en ${spotName(p)}`,
    body: `${creador} ${busca(p)} · ${when(p, now)} · ${municipio(p.spot!.ciudad)}`,
  }),

  apuntado: (p: PartidaDoc, jugador: string): Text => ({
    title: `${jugador} se ha apuntado`,
    body: `Ya sois ${p.numParticipantes} en ${spotName(p)}`,
  }),

  salida: (p: PartidaDoc, jugador: string): Text => ({
    title: `${jugador} ha salido de la partida`,
    body:
      p.numParticipantes === 1
        ? `Te has quedado solo en ${spotName(p)}`
        : `Quedáis ${p.numParticipantes} en ${spotName(p)}`,
  }),

  expulsado: (p: PartidaDoc, now: Date): Text => ({
    title: "Ya no estás en la partida",
    body: `${spotName(p)} · ${when(p, now)}`,
  }),

  cancelada: (p: PartidaDoc, autor: string): Text => ({
    title: "Partida cancelada",
    body: `${autor} ha cancelado la partida en ${spotName(p)}`,
  }),

  recordatorio: (p: PartidaDoc, minutos: number): Text => ({
    title: `Tu partida empieza en ${minutos} min`,
    body: `${spotName(p)} · sois ${p.numParticipantes}`,
  }),

  mensaje: (p: PartidaDoc, autor: string, texto: string): Text => ({
    title: `${autor} · ${spotName(p)}`,
    body: truncate(texto),
  }),
};

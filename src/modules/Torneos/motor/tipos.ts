/**
 * Tipos del motor de torneos. El motor son funciones puras: reciben partidos y
 * devuelven partidos nuevos, sin base de datos ni reloj propio.
 */

export type Lado = "A" | "B";
export type Fase = "grupos" | "cuadro";

export type EstadoPartido =
  | "pendiente"
  /** Con mesa asignada, esperando a que las parejas se presenten */
  | "llamado"
  | "en_juego"
  /** Una pareja ha metido el resultado y falta la confirmación del rival */
  | "enviado"
  | "disputa"
  | "finalizado";

export type Juego = { a: number; b: number };

export type Formato = { golesPorJuego: number; mejorDe: 1 | 3 | 5 };

/** A qué se juega en cada parte de una categoría; lo que falta va como el cuadro */
export type Formatos = {
  cuadro: Formato;
  grupos?: Formato | null;
  semifinal?: Formato | null;
  final?: Formato | null;
};

export type Destino = { partido: string; lado: Lado };

export type Partido = {
  id: string;
  fase: Fase;
  /** Solo en fase de grupos */
  grupo?: number;
  /** 1 = primera ronda */
  ronda: number;
  posicion: number;
  /** null = todavía no se sabe quién llega, o hueco de exención */
  parejaA: string | null;
  parejaB: string | null;
  /** La pareja de ese lado se retiró antes de conocerse su rival: el rival pasa sin jugar */
  ausente?: Lado;
  siguienteGanador?: Destino;
  /** Tercer puesto hoy; doble eliminación y consolación más adelante */
  siguientePerdedor?: Destino;
  estado: EstadoPartido;
  juegos: Juego[];
  ganador: string | null;
  mesa: number | null;
  /** Milisegundos (epoch) en que terminó; sirve para el descanso mínimo */
  terminadoEn?: number;
};

export type ParejaSorteo = {
  id: string;
  /** 1 = mejor cabeza de serie; sin valor = entra al sorteo */
  cabezaDeSerie?: number;
};

export type FilaClasificacion = {
  pareja: string;
  jugados: number;
  ganados: number;
  perdidos: number;
  golesFavor: number;
  golesContra: number;
};

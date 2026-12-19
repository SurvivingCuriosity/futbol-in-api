import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

const { ObjectId, Mixed } = Schema.Types;

export const TIPOS_TORNEO = ["bar", "grande"] as const;
/** cancelado: su creador ya no tiene cuenta activa; se conserva, pero no se juega ni se anuncia */
export const ESTADOS_TORNEO = ["inscripcion", "en_curso", "finalizado", "cancelado"] as const;
/**
 * publico: lo ve cualquiera y sale en las listas. privado: solo con su enlace.
 * participantes: solo quien juega u organiza; el enlace enseña lo justo para apuntarse.
 */
export const VISIBILIDADES = ["publico", "privado", "participantes"] as const;
/** contrasena: se apunta quien la sabe · manual: solo añade parejas quien organiza */
/**
 * Cómo se apuntan los jugadores (quien organiza puede añadir parejas siempre). Un torneo
 * admite varias a la vez, salvo `libre` y `manual`, que van solas:
 * qr = con el código que lleva el QR; contrasena = escribiéndola; libre = sin clave;
 * aprobacion = piden plaza y quien organiza acepta; manual = solo quien organiza.
 */
export const MODOS_INSCRIPCION = ["qr", "contrasena", "libre", "aprobacion", "manual"] as const;
/** Un torneo que solo ven sus participantes no se puede abrir para apuntarse desde fuera */
export const MODOS_EN_PRIVADO: readonly string[] = ["qr", "manual"];
export const ROLES_COLABORADOR = ["organizador", "arbitro"] as const;
export const FORMATOS_CATEGORIA = ["eliminatoria", "grupos_eliminatoria"] as const;
export const FASES_CATEGORIA = ["inscripcion", "grupos", "cuadro", "finalizada"] as const;
const ESTADOS_PARTIDO = ["pendiente", "llamado", "en_juego", "enviado", "disputa", "finalizado"];

const FormatoSchema = new Schema(
  {
    golesPorJuego: { type: Number, required: true },
    mejorDe: { type: Number, enum: [1, 3, 5], required: true },
  },
  { _id: false }
);

const CategoriaSchema = new Schema({
  nombre: { type: String, required: true },
  formato: { type: String, enum: FORMATOS_CATEGORIA, required: true },
  numGrupos: { type: Number },
  /** Parejas de cada grupo que pasan al cuadro */
  pasan: { type: Number },
  /** Pasan todas: los grupos solo deciden el sitio de cada una en el cuadro */
  pasanTodas: { type: Boolean },
  /** Parejas previstas cuando el número está cerrado */
  plazas: { type: Number },
  formatoGrupos: { type: FormatoSchema },
  formatoCuadro: { type: FormatoSchema, required: true },
  formatoSemifinal: { type: FormatoSchema },
  formatoFinal: { type: FormatoSchema },
  tercerPuesto: { type: Boolean, default: false },
  eliminacion: { type: String, enum: ["simple", "doble"], default: "simple" },
  repesca: { type: Boolean, default: false },
  fase: { type: String, enum: FASES_CATEGORIA, default: "inscripcion" },
  /** Composición de cada grupo tras el sorteo */
  grupos: { type: [[ObjectId]], default: [] },
});

const TorneoSchema = new Schema(
  {
    tipo: { type: String, enum: TIPOS_TORNEO, required: true },
    nombre: { type: String, required: true },
    fecha: { type: Date, required: true },
    spotId: { type: ObjectId, ref: "Spot" },
    // Copia de los datos del bar: el torneo se sigue mostrando aunque el bar cambie
    spot: { nombre: String, ciudad: String },
    /** Dónde se juega cuando no es un bar de la app */
    lugar: { nombre: String, direccion: String, lat: Number, lng: Number, googlePlaceId: String },
    // GeoJSON [lng, lat] del bar o del sitio: con esto la lista enseña los torneos de cerca.
    // Sin definir (nunca un objeto vacío) en los torneos anteriores, o el índice los rechaza.
    location: {
      type: { type: String, enum: ["Point"] },
      coordinates: { type: [Number], default: undefined },
    },
    visibilidad: { type: String, enum: VISIBILIDADES, required: true },
    inscripcion: {
      modos: { type: [String], enum: MODOS_INSCRIPCION },
      /** Los torneos creados cuando solo se podía elegir una forma; se lee con `modosDe` */
      modo: { type: String, enum: MODOS_INSCRIPCION },
      passwordHash: { type: String },
      /** Lo que lleva el QR para apuntarse; se puede generar otro */
      codigo: { type: String },
    },
    inscripcionAbierta: { type: Boolean, default: true },
    estado: { type: String, enum: ESTADOS_TORNEO, default: "inscripcion" },
    /** En pausa (comida, incidencias): no se llama a nadie a las mesas */
    pausado: { type: Boolean, default: false },
    creadorId: { type: ObjectId, ref: "User", required: true },
    colaboradores: {
      type: [
        new Schema(
          {
            userId: { type: ObjectId, ref: "User", required: true },
            rol: { type: String, enum: ROLES_COLABORADOR, required: true },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    mesas: {
      type: [new Schema({ numero: { type: Number, required: true } }, { _id: false })],
      default: [],
    },
    /** Minutos de descanso mínimo entre dos partidos de una pareja */
    descansoMin: { type: Number, default: 0 },
    /** Ruta del cartel (foto de portada) en el almacenamiento */
    cartel: { type: String, default: null },
    /** Va en el enlace/QR para seguir un torneo privado */
    tokenSeguimiento: { type: String, required: true },
    categorias: { type: [CategoriaSchema], default: [] },
    /** Sube con cada cambio: los clientes la consultan para saber si deben recargar */
    version: { type: Number, default: 1 },
    /** Mientras no haya pasado, otra operación está modificando el torneo */
    bloqueoHasta: { type: Date, default: null },
    /** Qué operación tiene la reserva: solo ella puede guardar y soltarla */
    bloqueoDe: { type: String, default: null },
  },
  { timestamps: true }
);
TorneoSchema.index({ creadorId: 1, fecha: -1 });
TorneoSchema.index({ "colaboradores.userId": 1 });
TorneoSchema.index({ location: "2dsphere" });
TorneoSchema.index({ visibilidad: 1, estado: 1, spotId: 1, fecha: 1 });

/** Inscripción de una pareja en una categoría. Guarda copia del equipo tal como era. */
const ParejaSchema = new Schema(
  {
    torneoId: { type: ObjectId, ref: "Torneo", required: true },
    categoriaId: { type: ObjectId, required: true },
    /** Sin valor = pareja sin cuenta, añadida a mano */
    equipoId: { type: ObjectId, ref: "Equipo" },
    nombre: { type: String, required: true },
    color: { type: String, default: null },
    foto: { type: String, default: null },
    jugadores: {
      type: [
        new Schema(
          {
            userId: { type: ObjectId, ref: "User" },
            nombre: { type: String, required: true },
            /** Código de un solo uso para que una cuenta se quede esta plaza; solo en plazas sin cuenta */
            codigoPlaza: { type: String },
          },
          { _id: false }
        ),
      ],
      required: true,
    },
    /** 1 = mejor; sin valor = entra al sorteo */
    cabezaDeSerie: { type: Number, default: null },
    pagado: { type: Boolean, default: false },
    /** pendiente: ha pedido plaza y espera a que quien organiza la acepte */
    estado: { type: String, enum: ["activa", "retirada", "pendiente"], default: "activa" },
    puestoFinal: { type: Number, default: null },
  },
  { timestamps: true }
);
ParejaSchema.index({ torneoId: 1 });
ParejaSchema.index({ "jugadores.userId": 1, torneoId: 1 });

const DestinoSchema = new Schema(
  { partido: { type: String, required: true }, lado: { type: String, enum: ["A", "B"], required: true } },
  { _id: false }
);

/** Un partido tal como lo maneja el motor, más los datos de la confirmación */
const PartidoSchema = new Schema(
  {
    torneoId: { type: ObjectId, ref: "Torneo", required: true },
    categoriaId: { type: ObjectId, required: true },
    /** Identificador del motor, único dentro de la categoría (p. ej. "c-r1-0") */
    clave: { type: String, required: true },
    fase: { type: String, enum: ["grupos", "cuadro"], required: true },
    grupo: { type: Number },
    /** Solo con doble eliminación */
    cuadro: { type: String, enum: ["ganadores", "perdedores", "final"] },
    ronda: { type: Number, required: true },
    posicion: { type: Number, required: true },
    parejaA: { type: ObjectId, ref: "ParejaTorneo", default: null },
    parejaB: { type: ObjectId, ref: "ParejaTorneo", default: null },
    ausente: { type: String, enum: ["A", "B"] },
    siguienteGanador: { type: DestinoSchema },
    siguientePerdedor: { type: DestinoSchema },
    estado: { type: String, enum: ESTADOS_PARTIDO, default: "pendiente" },
    juegos: {
      type: [new Schema({ a: Number, b: Number }, { _id: false })],
      default: [],
    },
    ganador: { type: ObjectId, ref: "ParejaTorneo", default: null },
    mesa: { type: Number, default: null },
    /** Milisegundos (epoch), como en el motor */
    terminadoEn: { type: Number },
    llamadoEn: { type: Date },
    /** Pareja que envió el resultado pendiente de confirmar */
    enviadoPor: { type: ObjectId, ref: "ParejaTorneo" },
    /** Pasado este momento sin respuesta, el resultado enviado se da por bueno */
    confirmarAntesDe: { type: Date },
  },
  { timestamps: true }
);
PartidoSchema.index({ torneoId: 1, categoriaId: 1, clave: 1 }, { unique: true });
PartidoSchema.index({ estado: 1, confirmarAntesDe: 1 });

/** Historial: solo se añade, nunca se modifica ni se borra mientras exista el torneo */
const EventoSchema = new Schema(
  {
    torneoId: { type: ObjectId, ref: "Torneo", required: true },
    /** null = lo hizo la aplicación (llamada a mesa, plazo vencido) */
    actorId: { type: ObjectId, ref: "User", default: null },
    tipo: { type: String, required: true },
    partidoId: { type: ObjectId },
    parejaId: { type: ObjectId },
    antes: { type: Mixed },
    despues: { type: Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
EventoSchema.index({ torneoId: 1, createdAt: -1 });

export type TorneoDoc = HydratedDocument<InferSchemaType<typeof TorneoSchema>>;
export type ParejaDoc = HydratedDocument<InferSchemaType<typeof ParejaSchema>>;
export type PartidoDoc = HydratedDocument<InferSchemaType<typeof PartidoSchema>>;

export const TorneoModel = model<TorneoDoc>("Torneo", TorneoSchema);
export const ParejaTorneoModel = model<ParejaDoc>("ParejaTorneo", ParejaSchema);
export const PartidoTorneoModel = model<PartidoDoc>("PartidoTorneo", PartidoSchema);
export const TorneoEventoModel = model("TorneoEvento", EventoSchema);

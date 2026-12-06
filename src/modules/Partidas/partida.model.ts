import {
  EstadoPartidaGuardado,
  NivelPartida,
  Posicion,
  RolParticipante,
  TipoFutbolin,
  TipoInicioPartida,
} from "futbol-in-core/enum";
import { HydratedDocument, InferSchemaType, model, Schema } from "mongoose";

/** Estado del envío del aviso "partida nueva en tu zona" */
export enum FanoutEstado {
  /** Aún no se ha intentado enviar */
  PENDIENTE = "pendiente",
  /** Creada en horario de silencio: se enviará por la mañana */
  DIFERIDO = "diferido",
  /** Un proceso lo está enviando ahora mismo */
  ENVIANDO = "enviando",
  HECHO = "hecho",
  /** No se envía (partida inmediata creada de noche, cancelada antes, etc.) */
  OMITIDO = "omitido",
}

const ParticipanteSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    rol: {
      type: String,
      enum: Object.values(RolParticipante),
      required: true,
    },
    joinedAt: { type: Date, required: true },
    /** Último aviso de chat enviado a este participante (para no saturar) */
    ultimoPushChatAt: { type: Date },
  },
  { _id: false }
);

const PartidaSchema = new Schema(
  {
    spotId: { type: Schema.Types.ObjectId, ref: "Spot", required: true },
    // Copia de los datos del futbolín: la partida se sigue pudiendo mostrar
    // aunque el futbolín se edite o se borre después.
    spot: {
      nombre: { type: String, required: true },
      ciudad: { type: String, required: true },
      tipoFutbolin: {
        type: String,
        enum: Object.values(TipoFutbolin),
        required: true,
      },
      googlePlaceId: { type: String, required: true },
    },
    // GeoJSON [lng, lat], copiado del futbolín
    location: {
      type: { type: String, enum: ["Point"], required: true },
      coordinates: { type: [Number], required: true },
    },
    creadorId: { type: Schema.Types.ObjectId, ref: "User", required: true },

    tipoInicio: {
      type: String,
      enum: Object.values(TipoInicioPartida),
      required: true,
    },
    // Instantes en UTC calculados siempre con el reloj del servidor
    inicio: { type: Date, required: true },
    /** Desde aquí ya no se admite gente */
    cierreAt: { type: Date, required: true },
    /** Desde aquí la partida se da por finalizada */
    finAt: { type: Date, required: true },

    estado: {
      type: String,
      enum: Object.values(EstadoPartidaGuardado),
      default: EstadoPartidaGuardado.ACTIVA,
    },

    /** Jugadores que busca el creador; null = abierta */
    plazasBuscadas: { type: Number, default: null },
    /** Máximo de participantes contando al creador */
    plazasMax: { type: Number, required: true },
    /** Siempre igual a participantes.length; permite comprobar plazas de forma atómica */
    numParticipantes: { type: Number, default: 1 },
    /** El creador es siempre el primero */
    participantes: { type: [ParticipanteSchema], default: [] },
    /** Usuarios expulsados por el creador: no pueden volver a apuntarse */
    expulsados: { type: [Schema.Types.ObjectId], default: [] },

    nota: { type: String, maxlength: 140, default: null },
    nivel: { type: String, enum: [...Object.values(NivelPartida), null], default: null },
    posicionBuscada: {
      type: String,
      enum: [Posicion.DELANTERO, Posicion.PORTERO, Posicion.POLIVALENTE, null],
      default: null,
    },

    notif: {
      fanoutEstado: {
        type: String,
        enum: Object.values(FanoutEstado),
        default: FanoutEstado.PENDIENTE,
      },
      fanoutClaimAt: { type: Date },
      fanoutEnviados: { type: Number, default: 0 },
      /** Cuándo se envió (o se descartó) el recordatorio; null = pendiente */
      recordatorioAt: { type: Date, default: null },
    },

    /** Oculta por moderación a la espera de revisión */
    oculta: { type: Boolean, default: false },
    canceladaAt: { type: Date },
    canceladaPor: { type: Schema.Types.ObjectId, ref: "User" },
    finalizadaAt: { type: Date },
    numMensajes: { type: Number, default: 0 },
  },
  { timestamps: true }
);

PartidaSchema.index({ location: "2dsphere" });
PartidaSchema.index({ estado: 1, finAt: 1 });
PartidaSchema.index({ estado: 1, inicio: 1 });
PartidaSchema.index({ spotId: 1, estado: 1, finAt: 1 });
PartidaSchema.index({ "participantes.userId": 1, finAt: -1 });
PartidaSchema.index({ creadorId: 1, estado: 1, finAt: 1 });
PartidaSchema.index({ creadorId: 1, createdAt: -1 });

export type Partida = InferSchemaType<typeof PartidaSchema>;
export type PartidaDoc = HydratedDocument<Partida>;
export const PartidaModel = model<PartidaDoc>("Partida", PartidaSchema);

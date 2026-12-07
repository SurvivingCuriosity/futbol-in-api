import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import {
  CrearPartidaBody,
  EnviarMensajeBody,
  ExpulsarParams,
  FeedPartidasQuery,
  MensajesQuery,
  PartidaIdParams,
} from "futbol-in-core/schemas";
import { MensajeService } from "./mensaje.service";
import { PartidaService } from "./partida.service";

const viewer = (req: ValidatedRequest) => ({
  id: req.user!.id,
  role: req.dbUser!.role,
  name: req.dbUser!.name,
});

export const PartidaController = {
  config: async () => ok(PartidaService.config(), "Configuración de partidas"),

  feed: async (req: ValidatedRequest<any, any, FeedPartidasQuery>) => {
    const data = await PartidaService.feed(req.dbUser!, req.validatedQuery!);
    return ok(data, "Partidas");
  },

  crear: async (req: ValidatedRequest<any, CrearPartidaBody>) => {
    const data = await PartidaService.crear(req.dbUser!, req.validated!);
    return ok(data, "Partida publicada");
  },

  detalle: async (req: ValidatedRequest<PartidaIdParams>) => {
    const data = await PartidaService.detalle(viewer(req), req.validatedParams!.id);
    return ok(data, "Partida");
  },

  apuntarse: async (req: ValidatedRequest<PartidaIdParams>) => {
    const data = await PartidaService.apuntarse(req.dbUser!, req.validatedParams!.id);
    return ok(data, "Te has apuntado a la partida");
  },

  salir: async (req: ValidatedRequest<PartidaIdParams>) => {
    const data = await PartidaService.salir(req.dbUser!, req.validatedParams!.id);
    return ok(data, "Has salido de la partida");
  },

  expulsar: async (req: ValidatedRequest<ExpulsarParams>) => {
    const { id, userId } = req.validatedParams!;
    const data = await PartidaService.expulsar(req.dbUser!, id, userId);
    return ok(data, "Jugador expulsado");
  },

  cancelar: async (req: ValidatedRequest<PartidaIdParams>) => {
    const data = await PartidaService.cancelar(viewer(req), req.validatedParams!.id);
    return ok(data, "Partida cancelada");
  },

  mensajes: async (
    req: ValidatedRequest<PartidaIdParams, any, MensajesQuery>
  ) => {
    const data = await MensajeService.listar(
      req.dbUser!,
      req.validatedParams!.id,
      req.validatedQuery!
    );
    return ok(data, "Mensajes");
  },

  enviarMensaje: async (
    req: ValidatedRequest<PartidaIdParams, EnviarMensajeBody>
  ) => {
    const { mensaje } = await MensajeService.enviar(
      req.dbUser!,
      req.validatedParams!.id,
      req.validated!
    );
    return ok(mensaje, "Mensaje enviado");
  },
};

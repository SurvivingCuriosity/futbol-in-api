import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import {
  CrearEquipoBody,
  EditarEquipoBody,
  BuscarJugadoresQuery,
  EquipoIdParams,
  InvitarBody,
  InvitacionParams,
  UnirseEquipoBody,
} from "./equipo.schemas";
import { EquipoService } from "./equipo.service";

type ConId = ValidatedRequest<EquipoIdParams>;

export const EquipoController = {
  crear: async (req: ValidatedRequest<any, CrearEquipoBody>) =>
    ok(await EquipoService.crear(req.dbUser!, req.validated!), "Equipo creado"),

  listar: async (req: ValidatedRequest) =>
    ok(await EquipoService.listar(req.dbUser!), "Tus equipos"),

  detalle: async (req: ConId) =>
    ok(await EquipoService.detalle(req.dbUser!, req.validatedParams!.id), "Equipo"),

  aceptar: async (req: ConId) =>
    ok(await EquipoService.aceptar(req.dbUser!, req.validatedParams!.id), "Ya sois equipo"),

  rechazar: async (req: ConId) =>
    ok(await EquipoService.rechazar(req.dbUser!, req.validatedParams!.id), "Invitación rechazada"),

  buscar: async (req: ValidatedRequest<any, any, BuscarJugadoresQuery>) =>
    ok(await EquipoService.buscar(req.dbUser!, req.validatedQuery!.q)),

  buscarJugadores: async (req: ValidatedRequest<any, any, BuscarJugadoresQuery>) =>
    ok(await EquipoService.buscarJugadores(req.dbUser!, req.validatedQuery!.q)),

  invitar: async (req: ValidatedRequest<EquipoIdParams, InvitarBody>) =>
    ok(
      await EquipoService.invitar(req.dbUser!, req.validatedParams!.id, req.validated!.companero),
      "Invitación enviada"
    ),

  invitacion: async (req: ValidatedRequest<InvitacionParams>) =>
    ok(await EquipoService.invitacion(req.validatedParams!.token)),

  unirse: async (req: ValidatedRequest<any, UnirseEquipoBody>) =>
    ok(await EquipoService.unirse(req.dbUser!, req.validated!.token), "Ya sois equipo"),

  editar: async (req: ValidatedRequest<EquipoIdParams, EditarEquipoBody>) =>
    ok(
      await EquipoService.editar(req.dbUser!, req.validatedParams!.id, req.validated!),
      "Equipo actualizado"
    ),

  cambiarFoto: async (req: ConId) =>
    ok(
      await EquipoService.cambiarFoto(req.dbUser!, req.validatedParams!.id, req.file),
      "Foto actualizada"
    ),

  disolver: async (req: ConId) =>
    ok(await EquipoService.disolver(req.dbUser!, req.validatedParams!.id), "Equipo disuelto"),
};

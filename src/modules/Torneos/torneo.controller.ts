import { ok } from "@/utils/ApiResponse";
import { ValidatedRequest } from "@/utils/types";
import { TorneoService as S } from "./torneo.service";

// Los cuerpos y parámetros llegan ya validados por los esquemas de torneo.schemas.ts
type Req = ValidatedRequest<any, any, any>;
const id = (req: Req) => req.validatedParams!.id as string;

export const TorneoController = {
  crear: async (req: Req) => ok(await S.crear(req.dbUser!, req.validated!), "Torneo creado"),
  permisos: async (req: Req) => ok(S.permisos(req.dbUser!), "Permisos"),
  mios: async (req: Req) => ok(await S.mios(req.dbUser!), "Tus torneos"),
  publicos: async (req: Req) => ok(await S.publicos(req.validatedQuery!), "Torneos"),
  ver: async (req: Req) => ok(await S.ver(id(req), req.dbUser, req.validatedQuery!.t), "Torneo"),
  version: async (req: Req) =>
    ok(await S.version(id(req), req.dbUser, req.validatedQuery!.t), "Versión"),
  editar: async (req: Req) =>
    ok(await S.editar(req.dbUser!, id(req), req.validated!), "Torneo actualizado"),
  borrar: async (req: Req) => ok(await S.borrar(req.dbUser!, id(req)), "Torneo borrado"),

  sortear: async (req: Req) =>
    ok(await S.sortear(req.dbUser!, id(req), req.validated!), "Sorteo hecho"),
  deshacerSorteo: async (req: Req) =>
    ok(await S.deshacerSorteo(req.dbUser!, id(req), req.validated!.categoriaId), "Sorteo deshecho"),
  abrirCuadro: async (req: Req) =>
    ok(await S.abrirCuadro(req.dbUser!, id(req), req.validated!.categoriaId), "Cuadro abierto"),

  regenerarCodigo: async (req: Req) => ok(await S.regenerarCodigo(req.dbUser!, id(req)), "Código nuevo"),
  apuntarse: async (req: Req) =>
    ok(await S.apuntarse(req.dbUser!, id(req), req.validated!), "Pareja inscrita"),
  cambiarCartel: async (req: Req) => ok(await S.cambiarCartel(req.dbUser!, id(req), req.file), "Cartel actualizado"),
  trayectoria: async (req: Req) => ok(await S.trayectoria(req.dbUser!, req.validatedQuery?.equipoId)),
  avisos: async (req: Req) => ok(await S.avisos(req.dbUser!)),
  altaEquipo: async (req: Req) =>
    ok(await S.altaEquipo(req.dbUser!, id(req), req.validated!), "Pareja añadida"),
  altaManual: async (req: Req) =>
    ok(await S.altaManual(req.dbUser!, id(req), req.validated!), "Pareja añadida"),
  editarPareja: async (req: Req) =>
    ok(
      await S.editarPareja(req.dbUser!, id(req), req.validatedParams!.parejaId, req.validated!),
      "Pareja actualizada"
    ),
  ponerCabezas: async (req: Req) =>
    ok(await S.ponerCabezas(req.dbUser!, id(req), req.validated!), "Cabezas de serie guardadas"),
  aceptarPareja: async (req: Req) =>
    ok(await S.aceptarPareja(req.dbUser!, id(req), req.validatedParams!.parejaId), "Pareja aceptada"),
  quitarPareja: async (req: Req) =>
    ok(await S.quitarPareja(req.dbUser!, id(req), req.validatedParams!.parejaId), "Pareja retirada"),

  resultado: async (req: Req) =>
    ok(
      await S.enviarResultado(req.dbUser!, id(req), req.validatedParams!.partidoId, req.validated!.juegos),
      "Resultado guardado"
    ),
  confirmar: async (req: Req) =>
    ok(
      await S.responderResultado(req.dbUser!, id(req), req.validatedParams!.partidoId, true),
      "Resultado confirmado"
    ),
  rechazar: async (req: Req) =>
    ok(
      await S.responderResultado(req.dbUser!, id(req), req.validatedParams!.partidoId, false),
      "Resultado rechazado"
    ),
  noPresentado: async (req: Req) =>
    ok(
      await S.marcarNoPresentado(
        req.dbUser!, id(req), req.validatedParams!.partidoId, req.validated!.parejaId
      ),
      "Partido dado por perdido"
    ),
  empezar: async (req: Req) =>
    ok(await S.empezarPartido(req.dbUser!, id(req), req.validatedParams!.partidoId), "Partido en juego"),
  mesa: async (req: Req) =>
    ok(
      await S.moverMesa(req.dbUser!, id(req), req.validatedParams!.partidoId, req.validated!.mesa),
      "Mesa actualizada"
    ),

  agregarColaborador: async (req: Req) =>
    ok(await S.agregarColaborador(req.dbUser!, id(req), req.validated!), "Colaborador añadido"),
  quitarColaborador: async (req: Req) =>
    ok(
      await S.quitarColaborador(req.dbUser!, id(req), req.validatedParams!.userId),
      "Colaborador quitado"
    ),
  codigoPlaza: async (req: Req) => {
    const { parejaId, plaza } = req.validatedParams!;
    return ok(await S.codigoPlaza(req.dbUser!, id(req), parejaId, plaza), "Código de la plaza");
  },
  asignarPlaza: async (req: Req) => {
    const { parejaId, plaza } = req.validatedParams!;
    return ok(await S.asignarPlaza(req.dbUser!, id(req), parejaId, plaza, req.validated!.username), "Cuenta vinculada");
  },
  liberarPlaza: async (req: Req) => {
    const { parejaId, plaza } = req.validatedParams!;
    return ok(await S.liberarPlaza(req.dbUser!, id(req), parejaId, plaza), "Cuenta quitada");
  },
  verPlaza: async (req: Req) => ok(await S.verPlaza(id(req), req.validatedParams!.codigo), "Plaza"),
  reclamarPlaza: async (req: Req) =>
    ok(await S.reclamarPlaza(req.dbUser!, id(req), req.validatedParams!.codigo), "Plaza reclamada"),

  historial: async (req: Req) => ok(await S.historial(req.dbUser!, id(req)), "Historial"),
};

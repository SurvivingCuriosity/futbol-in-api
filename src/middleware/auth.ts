import { UserDoc, UserModel } from '@/modules/User/user.model';
import { ApiError, apiError } from '@/utils/ApiError';
import { isElevatedRole } from '@/utils/authz';
import { UserStatus } from 'futbol-in-core/enum';
import { JwtPayload, verifyToken } from '@/utils/jwt';
import { NextFunction, Request, Response } from 'express';

const extractToken = (req: Request): string => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new ApiError(401, 'No autorizado');
  return token;
};

const verifyAuthToken = async (token: string): Promise<JwtPayload> => {
  try {
    const { payload } = await verifyToken(token);
    return payload;
  } catch {
    throw new ApiError(401, 'Token inválido o expirado');
  }
};

export const requireAuth = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  const token = extractToken(req);
  const payload = await verifyAuthToken(token);

  // Tras recuperar la contraseña, las sesiones abiertas antes se cierran.
  // Cuesta una lectura por clave primaria en cada petición con sesión.
  const user = await UserModel.findById(payload.id)
    .select('passwordChangedAt')
    .lean<Pick<UserDoc, 'passwordChangedAt'> | null>();
  if (user?.passwordChangedAt && (payload.iat ?? 0) * 1000 < user.passwordChangedAt.getTime()) {
    throw new ApiError(401, 'Token inválido o expirado');
  }

  req.user = payload;
  next();
};

/**
 * Va después de `requireAuth`. Comprueba en base de datos que la cuenta sigue
 * existiendo, tiene el email verificado y no está suspendida: el token dura
 * 30 días y su `status` puede estar desactualizado. Deja el usuario en `req.dbUser`.
 */
export const requireActiveUser = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  if (!req.user) throw new ApiError(401, 'No autorizado');

  const user = await UserModel.findById(req.user.id).lean<UserDoc | null>();
  if (!user) throw apiError(401, 'La cuenta ya no existe', 'CUENTA_INEXISTENTE');
  if (user.suspendido) {
    throw apiError(403, 'Tu cuenta está suspendida', 'CUENTA_SUSPENDIDA');
  }
  if (user.status !== UserStatus.DONE) {
    throw apiError(
      403,
      'Termina de configurar tu cuenta para usar esta función',
      'CUENTA_INCOMPLETA'
    );
  }

  req.dbUser = user;
  next();
};

/** Requiere un usuario autenticado con rol ADMIN o GOD */
export const requireAdmin = async (
  req: Request,
  _res: Response,
  next: NextFunction
) => {
  const token = extractToken(req);
  const payload = await verifyAuthToken(token);

  if (!isElevatedRole(payload.role)) {
    throw new ApiError(403, 'Requiere permisos de administrador');
  }

  req.user = payload;
  next();
};
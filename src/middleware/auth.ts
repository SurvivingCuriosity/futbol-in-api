import { ApiError } from '@/utils/ApiError';
import { isElevatedRole } from '@/utils/authz';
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
  req.user = await verifyAuthToken(token);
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
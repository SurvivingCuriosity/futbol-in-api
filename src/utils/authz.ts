import { ApiError } from "@/utils/ApiError";
import { UserRole } from "futbol-in-core/enum";

export const isElevatedRole = (role: string[] = []) =>
  role.includes(UserRole.ADMIN) || role.includes(UserRole.GOD);

export function assertOwnerOrElevated(
  ownerId: unknown,
  userJwt: { id: string; role: string[] },
  message = "No tienes permisos sobre este recurso"
) {
  const isOwner = String(ownerId) === userJwt.id;
  if (!isOwner && !isElevatedRole(userJwt.role)) {
    throw new ApiError(403, message);
  }
}

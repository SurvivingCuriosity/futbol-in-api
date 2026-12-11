import { randomInt } from "crypto";
import { JwtPayload } from "@/utils/jwt";
import { UserRole, UserStatus } from "futbol-in-core/enum";

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}
export function normalizeUsername(username: string) {
  return username.trim().toLowerCase();
}
export function gen6Code(): string {
  return randomInt(100000, 1000000).toString();
}

export function buildJwt (user:any, statusOverride?:UserStatus) {
  const payload: JwtPayload = {
    id: String(user._id),
    email: user.email ?? "",
    name: user.name ?? "",
    role: Array.isArray(user.role)
      ? user.role.map(String)
      : [String(user.role)],
    status: (statusOverride ?? user.status) as UserStatus,
    provider: user.provider ?? "",
    imagen: user.imagen ?? "",
  };
  return payload;
};
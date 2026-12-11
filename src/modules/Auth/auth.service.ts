import { sendResetEmail, sendVerifyEmail } from "@/infra/mailservice";
import { UserRepository } from "@/modules/User/user.repository";
import { ApiError, apiError } from "@/utils/ApiError";
import { JwtPayload, signToken } from "@/utils/jwt";
import * as bcrypt from "bcrypt";
import { AuthProvider, UserRole, UserStatus } from "futbol-in-core/enum";
import {
  GoogleSignInBody,
  LoginBody,
  RegisterBody,
  ResendCodeBody,
  VerifyEmailBody,
} from "futbol-in-core/schemas";
import { OAuth2Client } from "google-auth-library";
import { AuthRepository } from "./auth.repository";
import { ForgotPasswordBody, ResetPasswordBody } from "./auth.schemas";
import {
  buildJwt,
  gen6Code,
  normalizeEmail,
  normalizeUsername,
} from "./auth.utils";
const CODE_TTL_MINUTES = 10;
const BCRYPT_ROUNDS = 10;
// Sin este valor la librería de Google no comprueba para qué aplicación se
// emitió el token y aceptaría los de cualquier otra: mejor no arrancar.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
if (!GOOGLE_CLIENT_ID) throw new Error("Falta GOOGLE_CLIENT_ID");
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

const assertNotSuspended = (user: { suspendido?: boolean | null }) => {
  if (user.suspendido) {
    throw apiError(403, "Tu cuenta está suspendida", "CUENTA_SUSPENDIDA");
  }
};

const login = async ({ email, password }: LoginBody) => {
  const user = await AuthRepository.findByEmail(normalizeEmail(email));
  const valid = user && (await bcrypt.compare(password, user.password ?? ""));
  if (!valid) throw new ApiError(401, "Credenciales inválidas");
  assertNotSuspended(user);

  const payload: JwtPayload = {
    id: String(user._id),
    email: user.email ?? "",
    name: user.name ?? "",
    role: Array.isArray(user.role)
      ? user.role.map(String)
      : [String(user.role)],
    status: (user.status as UserStatus) ?? UserStatus.MUST_CONFIRM_EMAIL,
    provider: user.provider ?? "",
    imagen: user.imagen ?? "",
  };
  const token = await signToken(payload);
  return { token, user: payload };
};

const register = async ({ email, username, password }: RegisterBody) => {
  const emailN = normalizeEmail(email);
  const usernameN = normalizeUsername(username);

  const existingByEmail = await AuthRepository.findByEmail(emailN);
  if (existingByEmail)
    throw new ApiError(409, "Ya existe una cuenta con ese email");

  const existingByUsername =
    await UserRepository.findByUsernameInsensitive(usernameN);
  if (existingByUsername)
    throw new ApiError(409, "Nombre de usuario no disponible");

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const code = gen6Code();
  const codeHash = await bcrypt.hash(code, BCRYPT_ROUNDS);
  const expires = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);

  await UserRepository.create({
    email: emailN,
    name: usernameN, // o deja vacío si tienes "username" separado; ajusta si tu modelo lo tiene
    password: passwordHash,
    provider: AuthProvider.CREDENTIALS,
    status: UserStatus.MUST_CONFIRM_EMAIL,
    verificationCode: codeHash,
    verificationCodeExpires: expires,
  });

  await sendVerifyEmail(emailN, code);

  // login
  return login({ email, password });
};

const verifyEmail = async ({ email, code }: VerifyEmailBody) => {
  const emailN = normalizeEmail(email);
  const user = await AuthRepository.findByEmailWithSensitive(emailN);
  if (!user) throw new ApiError(404, "Usuario no encontrado");
  if (!user.verificationCode || !user.verificationCodeExpires)
    throw new ApiError(400, "No hay verificación pendiente");

  if (user.verificationCodeExpires.getTime() < Date.now()) {
    throw new ApiError(400, "El código ha expirado");
  }

  const okCode = await bcrypt.compare(code, user.verificationCode);
  if (!okCode) throw new ApiError(400, "Código inválido");

  await AuthRepository.markEmailVerified(user._id);


  const payload: JwtPayload = {
    id: String(user._id),
    email: user.email,
    name: user.name ?? "",
    role: Array.isArray(user.role)
      ? user.role.map(String)
      : [String(user.role)],
    status: UserStatus.DONE,
    provider: user.provider ?? AuthProvider.CREDENTIALS,
    imagen: user.imagen ?? "",
  };
  const token = await signToken(payload);
  return { token, user: payload };
};

const resendCode = async ({ email }: ResendCodeBody) => {
  const emailN = normalizeEmail(email);
  const user = await AuthRepository.findByEmailWithSensitive(emailN);
  if (!user) throw new ApiError(404, "Usuario no encontrado");
  if (user.status === UserStatus.DONE)
    throw new ApiError(400, "El correo ya está verificado");

  // Genera nuevo código y reinicia TTL
  const code = gen6Code();
  const codeHash = await bcrypt.hash(code, BCRYPT_ROUNDS);
  const expires = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);

  await AuthRepository.setVerificationCode(user._id, codeHash, expires);
  await sendVerifyEmail(emailN, code);
};

const RESET_MAX_ATTEMPTS = 5;
/** Tiempo mínimo entre dos correos de recuperación a la misma cuenta */
const RESET_RESEND_SECONDS = 60;

/**
 * No devuelve nada ni falla nunca según exista o no la cuenta: así no sirve
 * para averiguar qué correos están registrados.
 */
const forgotPassword = async ({ email }: ForgotPasswordBody) => {
  const emailN = normalizeEmail(email);
  const user = await AuthRepository.findByEmailWithSensitive(emailN);
  // Las cuentas de Google no tienen contraseña que recuperar
  if (!user || user.provider !== AuthProvider.CREDENTIALS || user.suspendido) return;

  // Con un código recién enviado no se manda otro: evita llenar un buzón ajeno
  const issuedAt = user.resetCodeExpires
    ? user.resetCodeExpires.getTime() - CODE_TTL_MINUTES * 60 * 1000
    : 0;
  if (Date.now() - issuedAt < RESET_RESEND_SECONDS * 1000) return;

  const code = gen6Code();
  const codeHash = await bcrypt.hash(code, BCRYPT_ROUNDS);
  const expires = new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000);
  await AuthRepository.setResetCode(user._id, codeHash, expires);
  await sendResetEmail(emailN, code);
};

const resetPassword = async ({ email, code, password }: ResetPasswordBody) => {
  // Un único mensaje para todos los fallos: no revela si la cuenta existe
  const invalid = () => new ApiError(400, "El código no es válido o ha caducado");

  const user = await AuthRepository.findByEmailWithSensitive(normalizeEmail(email));
  if (!user?.resetCode || !user.resetCodeExpires) throw invalid();
  if (user.resetCodeExpires.getTime() < Date.now()) throw invalid();

  if (!(await bcrypt.compare(code, user.resetCode))) {
    // Tras varios fallos el código se anula: 6 cifras no aguantan fuerza bruta
    const attempts = await AuthRepository.addResetAttempt(user._id);
    if (attempts >= RESET_MAX_ATTEMPTS) await AuthRepository.clearResetCode(user._id);
    throw invalid();
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  // Al segundo, como el `iat` de los tokens: el que se emita ahora ya vale
  const changedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
  await AuthRepository.resetPassword(user._id, passwordHash, changedAt);
};

export const googleSignIn = async ({ idToken }: GoogleSignInBody) => {
  const payload = await googleClient
    .verifyIdToken({ idToken, audience: GOOGLE_CLIENT_ID })
    .then((ticket) => ticket.getPayload())
    .catch(() => {
      // Firma inválida, token caducado o emitido para otra aplicación
      throw new ApiError(401, "No se pudo verificar la cuenta de Google");
    });
  if (!payload?.email || !payload.email_verified)
    throw new ApiError(400, "Email de Google no verificado");
  const email = normalizeEmail(payload.email);

  const existing = await AuthRepository.findByEmailWithSensitive(email);
  if (existing) {
    if (existing.provider !== AuthProvider.GOOGLE)
      throw new ApiError(409, "Este email ya está registrado con credenciales");
    assertNotSuspended(existing);
    // Login Google existente
    const p = buildJwt(existing);
    const token = await signToken(p);
    return { token, user: p };
  }

  // Alta Google -> debe crear username
  const created = await UserRepository.create({
    email,
    provider: AuthProvider.GOOGLE,
    status: UserStatus.MUST_CREATE_USERNAME,
    role: [UserRole.USER],
    imagen: "", // no importar picture
  });

  const p = buildJwt(created, UserStatus.MUST_CREATE_USERNAME);
  const token = await signToken(p);
  return { token, user: p };
};

export const setUsername = async ({
  userId,
  username,
}: {
  userId: string;
  username: string;
}) => {
  const usernameN = normalizeUsername(username);
  const me = await UserRepository.findById(userId);

  if (!me) throw new ApiError(404, "Usuario no encontrado");
  if (me.provider !== AuthProvider.GOOGLE)
    throw new ApiError(400, "Solo aplica a cuentas Google");
  if (me.status !== UserStatus.MUST_CREATE_USERNAME)
    throw new ApiError(400, "El usuario ya tiene username");

  const conflict = await UserRepository.findByUsernameInsensitive(usernameN);
  if (conflict) throw new ApiError(409, "Nombre de usuario no disponible");

  await AuthRepository.setUsernameAndDone(me._id, usernameN);

  const payload: JwtPayload = {
    id: String(me._id),
    email: me.email ?? "",
    name: me.name ?? "",
    role: Array.isArray(me.role)
      ? me.role.map(String)
      : [String(me.role)],
    status: UserStatus.DONE,
    provider: me.provider ?? "",
    imagen: me.imagen ?? "",
  };
  const token = await signToken(payload);

  return { token, user: payload };
};

export const AuthService = {
  login,
  register,
  verifyEmail,
  resendCode,
  forgotPassword,
  resetPassword,
  googleSignIn,
  setUsername,
};

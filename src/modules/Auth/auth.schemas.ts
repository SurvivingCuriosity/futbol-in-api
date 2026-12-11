import { registerSchema, resendCodeSchema } from "futbol-in-core/schemas";
import { z } from "zod";

// Aquí y no en futbol-in-core: solo los usa la API. Las reglas de la
// contraseña sí salen del paquete, para que sean las mismas que al registrarse.
export const forgotPasswordSchema = resendCodeSchema;
export type ForgotPasswordBody = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  email: z.email("Email inválido"),
  code: z.string("Código inválido").regex(/^\d{6}$/, "Código inválido"),
  password: registerSchema.shape.password,
});
export type ResetPasswordBody = z.infer<typeof resetPasswordSchema>;

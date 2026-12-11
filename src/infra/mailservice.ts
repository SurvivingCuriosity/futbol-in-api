import nodemailer from "nodemailer";

export const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_PORT === "465", // true solo si 465
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
});

const VERDE = "#6ed559";
// Poppins solo se ve en Apple Mail; Gmail y Outlook ignoran las fuentes web y usan Arial
const FUENTE = "'Poppins',Arial,Helvetica,sans-serif";
const LOGO = "https://futbolin.app/favicon/icon-192x192.png";

/*
 * Plantilla única de los correos. Con tablas y estilos en línea porque los
 * programas de correo no admiten otra cosa. `code` son siempre 6 dígitos
 * generados por la API: no lleva texto del usuario, no hay nada que escapar.
 */
type TextoCorreo = { titulo: string; texto: string };
const VERIFICAR: TextoCorreo = {
  titulo: "Verifica tu correo",
  texto: "Escribe este código en la aplicación para confirmar que este correo es tuyo.",
};
const RECUPERAR: TextoCorreo = {
  titulo: "Cambia tu contraseña",
  texto: "Escribe este código en la aplicación para elegir una contraseña nueva.",
};

export const plantillaCodigo = (code: string, { titulo, texto }: TextoCorreo = VERIFICAR) => `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;700&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:#0b0b0b;">
<div style="display:none;max-height:0;overflow:hidden;">Tu código de Futbol-in es ${code}. Caduca en 10 minutos.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0b0b;">
<tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#161616;border:1px solid #2a2a2a;border-radius:16px;">
    <tr><td align="center" style="padding:32px 32px 8px;">
      <img src="${LOGO}" width="64" height="64" alt="Futbol-in" style="display:block;border:0;border-radius:14px;">
      <div style="font-family:${FUENTE};font-size:24px;font-weight:700;color:#ffffff;padding-top:12px;">Futbol<span style="color:${VERDE};">-in</span></div>
    </td></tr>
    <tr><td align="center" style="padding:16px 32px 0;font-family:${FUENTE};font-size:20px;font-weight:700;color:#ffffff;">${titulo}</td></tr>
    <tr><td align="center" style="padding:8px 32px 0;font-family:${FUENTE};font-size:15px;line-height:22px;color:#b5b5b5;">${texto}</td></tr>
    <tr><td align="center" style="padding:24px 32px 0;">
      <div style="display:inline-block;background:#0b0b0b;border:1px solid ${VERDE};border-radius:12px;padding:14px 24px;font-family:${FUENTE};font-size:34px;font-weight:700;letter-spacing:8px;color:${VERDE};">${code}</div>
    </td></tr>
    <tr><td align="center" style="padding:16px 32px 32px;font-family:${FUENTE};font-size:13px;line-height:20px;color:#8a8a8a;">El código caduca en 10 minutos.<br>Si no has sido tú, ignora este mensaje: no cambiará nada.</td></tr>
  </table>
  <div style="max-width:480px;padding:20px 16px 0;font-family:${FUENTE};font-size:12px;line-height:18px;color:#6b6b6b;">Futbol-in · El mapa de los futbolines<br><a href="https://futbolin.app" style="color:#8a8a8a;">futbolin.app</a> · <a href="https://futbolin.app/privacidad" style="color:#8a8a8a;">Privacidad</a></div>
</td></tr>
</table>
</body>
</html>`;

export async function sendVerifyEmail(to:string, code:string) {
  const info = await transporter.sendMail({
    from: `${process.env.APP_NAME} <${process.env.FROM_EMAIL}>`,
    to,
    subject: `${code} es tu código de Futbol-in`,
    text: `Tu código de Futbol-in es: ${code}\n\nCaduca en 10 minutos. Si no has sido tú, ignora este mensaje.`,
    html: plantillaCodigo(code),
  });
  return info.messageId;
}

export async function sendResetEmail(to: string, code: string) {
  const info = await transporter.sendMail({
    from: `${process.env.APP_NAME} <${process.env.FROM_EMAIL}>`,
    to,
    subject: `${code} es tu código para cambiar la contraseña`,
    text: `Tu código para cambiar la contraseña de Futbol-in es: ${code}\n\nCaduca en 10 minutos. Si no has sido tú, ignora este mensaje: tu contraseña no cambia.`,
    html: plantillaCodigo(code, RECUPERAR),
  });
  return info.messageId;
}

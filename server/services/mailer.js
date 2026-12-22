import { createTransport } from 'nodemailer';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Envío de correo (registro y recuperación de contraseña). Con SMTP_*
// configurado se envía por SMTP real (cualquier relay gratuito sirve); sin
// SMTP, en desarrollo el correo va a una bandeja local `server/outbox/` para
// poder probar el flujo completo sin infraestructura. Nunca se expone el
// token en la respuesta HTTP salvo el flag explícito de desarrollo.
async function sendMail({ to, subject, text, html }) {
    if (process.env.SMTP_HOST) {
        const transporter = createTransport({
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT || 587),
            secure: process.env.SMTP_SECURE === '1',
            auth: process.env.SMTP_USER
                ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' }
                : undefined
        });
        await transporter.sendMail({
            from: process.env.MAIL_FROM || 'Prisma Creator Network <no-reply@prisma.local>',
            // Un no-reply puede llevar Reply-To: si el usuario responde pidiendo
            // ayuda, el mensaje cae en el buzón de soporte en vez de perderse.
            replyTo: process.env.MAIL_REPLY_TO || undefined,
            to,
            subject,
            text,
            ...(html ? { html } : {})
        });
        return { delivered: 'smtp' };
    }

    const outboxDir = path.join(__dirname, '..', 'outbox');
    await mkdir(outboxDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeName = String(to).replace(/[^a-zA-Z0-9@._-]/g, '_');
    const file = path.join(outboxDir, `${stamp}-${safeName}.txt`);
    await writeFile(file, `Para: ${to}\nAsunto: ${subject}\n\n${text}\n`, 'utf8');
    console.log(`[mail] correo guardado en outbox: ${path.basename(file)}`);
    return { delivered: 'outbox' };
}

// Plantilla HTML con la estética de Prisma: oscura, acento amarillo, tablas
// para compatibilidad con Gmail/Outlook y todo en estilos inline (los
// clientes de correo no cargan CSS externo).
function htmlEmail({ title, intro, code = '', link = '', linkLabel = '', footer }) {
    const escape = (value) => String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const font = "font-family:'Segoe UI',Arial,sans-serif;";
    return `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:0;background:#0a0a09;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a09;padding:36px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#111110;border:1px solid #262624;">
            <tr>
              <td style="padding:28px 32px 0;">
                <p style="margin:0;${font}font-size:11px;letter-spacing:6px;font-weight:700;color:#d9cd00;">PRISMA</p>
                <p style="margin:4px 0 0;${font}font-size:10px;letter-spacing:3px;text-transform:uppercase;color:#7a7a76;">Creator Network</p>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 32px 0;">
                <h1 style="margin:0 0 10px;${font}font-size:20px;line-height:1.3;font-weight:600;color:#f4f4f2;">${escape(title)}</h1>
                <p style="margin:0 0 24px;${font}font-size:14px;line-height:1.6;color:#b9b9b4;">${escape(intro)}</p>
              </td>
            </tr>
            ${code ? `<tr>
              <td style="padding:0 32px;">
                <div style="padding:18px 16px;background:#080807;border:1px solid #2a2a28;border-left:3px solid #d9cd00;text-align:center;">
                  <span style="font-family:Consolas,'Courier New',monospace;font-size:22px;letter-spacing:4px;color:#ffffff;word-break:break-all;">${escape(code)}</span>
                </div>
              </td>
            </tr>` : ''}
            ${link ? `<tr>
              <td style="padding:22px 32px 0;">
                <a href="${escape(link)}" style="display:inline-block;padding:11px 22px;background:#d9cd00;color:#111110;${font}font-size:13px;font-weight:700;letter-spacing:0.4px;text-decoration:none;">${escape(linkLabel || 'Abrir en el launcher')}</a>
              </td>
            </tr>` : ''}
            <tr>
              <td style="padding:22px 32px 0;">
                <p style="margin:0;padding-top:16px;border-top:1px solid #242422;${font}font-size:12px;line-height:1.6;color:#82827d;">${escape(footer)}</p>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 32px 28px;">
                <p style="margin:0;${font}font-size:11px;color:#5e5e5a;">Prisma Launcher · PCN</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export async function sendVerificationEmail({ to, username, token }) {
    const subject = 'Verifica tu cuenta de Prisma Creator Network';
    const text = [
        `Hola ${username}:`,
        '',
        'Tu código de verificación de Prisma Creator Network es:',
        '',
        token,
        '',
        'Pegalo en el launcher: iniciá sesión → «Crear cuenta» → «Verificar correo».',
        'El código vence en 24 horas y sólo se puede usar una vez.',
        '',
        'Si no creaste esta cuenta, ignorá este mensaje.'
    ].join('\n');
    const html = htmlEmail({
        title: 'Verifica tu cuenta',
        intro: `Hola ${username}: este es tu código de verificación.`,
        code: token,
        footer: 'Pegalo en el launcher: iniciá sesión → «Crear cuenta» → «Verificar correo». Vence en 24 horas y sólo se usa una vez.'
    });
    return sendMail({ to, subject, text, html });
}

export async function sendPasswordResetEmail({ to, username, token, link = "" }) {
    const subject = 'Restablece tu contraseña de Prisma Creator Network';
    const text = [
        `Hola ${username}:`,
        '',
        'Tu código para restablecer la contraseña de Prisma Creator Network es:',
        '',
        token,
        ...(link ? ['', 'O abrí este enlace con el launcher instalado:', link] : []),
        '',
        'Pegalo en el launcher: iniciá sesión → «Olvidé mi contraseña».',
        'El código vence en 1 hora y sólo se puede usar una vez.',
        '',
        'Si no lo pediste, ignorá este mensaje: tu contraseña no cambia.'
    ].join('\n');
    const html = htmlEmail({
        title: 'Restablece tu contraseña',
        intro: `Hola ${username}: pediste cambiar tu contraseña.`,
        code: token,
        link,
        linkLabel: 'Abrir en el launcher',
        footer: 'Pegalo en el launcher: iniciá sesión → «Olvidé mi contraseña». Vence en 1 hora y sólo se usa una vez. Si no lo pediste, ignorá este mensaje.'
    });
    return sendMail({ to, subject, text, html });
}

export async function sendUsernameRecoveryEmail({ to, username, publicId, token = "", link = "" }) {
    const subject = 'Tu usuario de Prisma Creator Network';
    const text = [
        `Hola ${username}:`,
        '',
        'Pediste recordar tu usuario de Prisma Creator Network.',
        '',
        publicId ? `Tu usuario es: @${publicId}` : `Tu usuario es: ${username}`,
        ...(link
            ? ['', 'Para cambiar tu usuario (o tu clave) abrí este enlace con el launcher instalado:', link]
            : []),
        ...(token ? ['', `Código: ${token}`] : []),
        '',
        'Podés iniciar sesión con ese usuario o con tu correo.',
        '',
        'Si no lo pediste, ignorá este mensaje.'
    ].join('\n');
    const html = htmlEmail({
        title: 'Tu usuario',
        intro: publicId ? `Tu usuario es @${publicId}.` : `Tu usuario es ${username}.`,
        code: token,
        link,
        linkLabel: 'Cambiar usuario o clave',
        footer: 'Podés iniciar sesión con ese usuario o con tu correo. Si no lo pediste, ignorá este mensaje.'
    });
    return sendMail({ to, subject, text, html });
}

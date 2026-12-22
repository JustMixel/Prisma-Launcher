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

// Plantilla HTML mínima con la estética de Prisma: oscuro, acento amarillo y
// todo en estilos inline (los clientes de correo no cargan CSS externo).
function htmlEmail({ title, intro, code = '', link = '', linkLabel = '', footer }) {
    const escape = (value) => String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    return `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:32px 16px;background:#0b0b0a;font-family:'Segoe UI',Arial,sans-serif;color:#e8e8e8;">
    <div style="max-width:480px;margin:0 auto;background:#121211;border:1px solid #2a2a28;padding:32px;">
      <p style="margin:0 0 24px;font-size:11px;letter-spacing:5px;font-weight:700;color:#d9cd00;">PRISMA CREATOR NETWORK</p>
      <h1 style="margin:0 0 12px;font-size:18px;color:#ffffff;">${escape(title)}</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#c9c9c9;">${escape(intro)}</p>
      ${code ? `<p style="margin:0 0 20px;padding:14px 10px;background:#080807;border:1px solid #3a3a3a;font-family:Consolas,monospace;font-size:18px;letter-spacing:2px;text-align:center;color:#ffffff;word-break:break-all;">${escape(code)}</p>` : ''}
      ${link ? `<p style="margin:0 0 20px;"><a href="${escape(link)}" style="display:inline-block;padding:10px 18px;background:#d9cd00;color:#111111;text-decoration:none;font-weight:700;font-size:14px;">${escape(linkLabel || 'Abrir en el launcher')}</a></p>` : ''}
      <p style="margin:0;font-size:12px;line-height:1.5;color:#8a8a8a;">${escape(footer)}</p>
    </div>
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

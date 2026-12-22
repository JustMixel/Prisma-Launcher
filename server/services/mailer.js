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
async function sendMail({ to, subject, text }) {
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
            text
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
    return sendMail({ to, subject, text });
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
        'Pegalo en el launcher: iniciá sesión → «Olvidé mis datos».',
        'El código vence en 1 hora y sólo se puede usar una vez.',
        '',
        'Si no lo pediste, ignorá este mensaje: tu contraseña no cambia.'
    ].join('\n');
    return sendMail({ to, subject, text });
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
    return sendMail({ to, subject, text });
}

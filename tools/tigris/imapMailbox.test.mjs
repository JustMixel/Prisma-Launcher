// Contrato del buzón IMAP de Gmail: alias únicos sobre la misma cuenta y
// decodificación del correo antes de buscar el enlace.
import { createAliasMailbox, decodeMailSource } from "./imapMailbox.mjs";

let failed = 0;
function check(name, ok) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        failed += 1;
    }
}

const config = { user: "cuenta.ejemplo@gmail.com" };
const first = createAliasMailbox(config, "abc123");
const second = createAliasMailbox(config, "def456");
check("el alias conserva el usuario y suma la etiqueta",
    first.email === "cuenta.ejemplo+abc123@gmail.com"
    && second.email !== first.email
    && first.provider === "gmail-imap");

const quoted = "Enlace: https://auth.storage.tigrisdata.io/u/email-verification?ticket=3Dabc=\r\n123&x=3Dy";
check("quoted-printable se decodifica antes de buscar",
    decodeMailSource(quoted).includes("ticket=abc123"));

if (failed) {
    process.exit(1);
}
console.log("imap mailbox ok");

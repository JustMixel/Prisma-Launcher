// La implementación canónica vive en `provision/gmail-mailbox.cjs`, en la raíz
// del repo. El agente la requiere como `./provision/gmail-mailbox.cjs`; este
// archivo mantiene esa resolución relativa sin duplicar el lector IMAP.
"use strict";

module.exports = require("../../../provision/gmail-mailbox.cjs");

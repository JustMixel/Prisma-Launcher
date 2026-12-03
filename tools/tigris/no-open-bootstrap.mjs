// language: JavaScript, file: tools/tigris/no-open-bootstrap.mjs, target: Node 24
// Bootstrap de NODE_OPTIONS --import: registra el loader antes del entrypoint.
import { register } from "node:module";

register(new URL("./no-open-loader.mjs", import.meta.url));

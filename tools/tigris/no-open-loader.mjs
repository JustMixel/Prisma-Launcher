// language: JavaScript, file: tools/tigris/no-open-loader.mjs, target: Node 24
// Loader ESM: redirige el import estático de "open" en la CLI a un no-op.
const STUB_URL = "open-suppressed:stub";
const STUB_SOURCE = "export default async function openSuppressed(){ return { pid: 0 }; }";

export async function resolve(specifier, context, nextResolve) {
    if (specifier === "open") return { url: STUB_URL, format: "module", shortCircuit: true };
    return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
    if (url === STUB_URL) return { format: "module", source: STUB_SOURCE, shortCircuit: true };
    return nextLoad(url, context);
}

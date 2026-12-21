// Relay HTTP CONNECT local: la salida del agente es esta direcciÃ³n y el trÃ¡fico
// sale por el egress del sistema (WARP). No imprime nada ni toca el pool.
"use strict";
const http = require("node:http");
const net = require("node:net");

const PORT = Number(process.env.RELAY_PORT || 8899);
const HOST = "127.0.0.1";

const server = http.createServer((req, res) => {
    // Proxy HTTP plano: reenvÃ­a la peticiÃ³n tal cual al destino.
    let target;
    try {
        target = new URL(req.url);
    } catch {
        res.writeHead(400).end();
        return;
    }
    const upstream = http.request({
        host: target.hostname,
        port: target.port || 80,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers: req.headers
    }, (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.on("error", () => upstream.destroy());
    req.pipe(upstream);
});

server.on("connect", (req, clientSocket, head) => {
    const [host, port] = String(req.url || "").split(":");
    if (!host) { clientSocket.destroy(); return; }
    const serverSocket = net.connect(Number(port) || 443, host, () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) serverSocket.write(head);
        serverSocket.pipe(clientSocket);
        clientSocket.pipe(serverSocket);
    });
    serverSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => serverSocket.destroy());
});

// Un socket roto no debe tumbar el relay completo.
process.on("uncaughtException", (error) => { try { console.error("[relay] excepcion:", error && error.message); } catch {} });
process.on("unhandledRejection", () => {});
server.on("clientError", (_error, socket) => { try { socket.destroy(); } catch {} });
server.listen(PORT, HOST, () => {
    console.log(`relay escuchando en ${HOST}:${PORT}`);
});


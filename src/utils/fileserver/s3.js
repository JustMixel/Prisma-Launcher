// Lectura local por bloques y SHA-256 incremental.
// El File Server ya no firma ni guarda credenciales de proveedor: el Worker
// entrega URLs de una hora y el launcher sólo lee el archivo en memoria acotada.

import { invoke } from "@tauri-apps/api/core";

export const LOCAL_CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_PRESIGN_SECONDS = 3600;

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function rotr(value, bits) {
    return (value >>> bits) | (value << (32 - bits));
}

export class Sha256 {
    constructor() {
        this.state = new Uint32Array([
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
            0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
        ]);
        this.buffer = new Uint8Array(64);
        this.bufferLength = 0;
        this.totalBits = 0;
        this.words = new Uint32Array(64);
    }

    update(data) {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        this.totalBits += bytes.length * 8;
        let offset = 0;
        while (offset < bytes.length) {
            const take = Math.min(64 - this.bufferLength, bytes.length - offset);
            this.buffer.set(bytes.subarray(offset, offset + take), this.bufferLength);
            this.bufferLength += take;
            offset += take;
            if (this.bufferLength === 64) {
                this.compress();
                this.bufferLength = 0;
            }
        }
        return this;
    }

    compress() {
        const words = this.words;
        for (let index = 0; index < 16; index += 1) {
            const base = index * 4;
            words[index] = (
                (this.buffer[base] << 24) |
                (this.buffer[base + 1] << 16) |
                (this.buffer[base + 2] << 8) |
                this.buffer[base + 3]
            ) >>> 0;
        }
        for (let index = 16; index < 64; index += 1) {
            const s0 = rotr(words[index - 15], 7) ^ rotr(words[index - 15], 18) ^ (words[index - 15] >>> 3);
            const s1 = rotr(words[index - 2], 17) ^ rotr(words[index - 2], 19) ^ (words[index - 2] >>> 10);
            words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
        }

        let [a, b, c, d, e, f, g, h] = this.state;
        for (let index = 0; index < 64; index += 1) {
            const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const choose = (e & f) ^ (~e & g);
            const temp1 = (h + s1 + choose + K[index] + words[index]) >>> 0;
            const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const majority = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + majority) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        this.state[0] = (this.state[0] + a) >>> 0;
        this.state[1] = (this.state[1] + b) >>> 0;
        this.state[2] = (this.state[2] + c) >>> 0;
        this.state[3] = (this.state[3] + d) >>> 0;
        this.state[4] = (this.state[4] + e) >>> 0;
        this.state[5] = (this.state[5] + f) >>> 0;
        this.state[6] = (this.state[6] + g) >>> 0;
        this.state[7] = (this.state[7] + h) >>> 0;
    }

    digestBytes() {
        const bitLength = this.totalBits;
        this.buffer[this.bufferLength] = 0x80;
        this.bufferLength += 1;
        if (this.bufferLength > 56) {
            this.buffer.fill(0, this.bufferLength);
            this.compress();
            this.bufferLength = 0;
        }
        this.buffer.fill(0, this.bufferLength, 64);
        this.buffer[56] = Math.floor(bitLength / 0x100000000000000) & 0xff;
        this.buffer[57] = Math.floor(bitLength / 0x1000000000000) & 0xff;
        this.buffer[58] = Math.floor(bitLength / 0x10000000000) & 0xff;
        this.buffer[59] = Math.floor(bitLength / 0x100000000) & 0xff;
        this.buffer[60] = Math.floor(bitLength / 0x1000000) & 0xff;
        this.buffer[61] = Math.floor(bitLength / 0x10000) & 0xff;
        this.buffer[62] = Math.floor(bitLength / 0x100) & 0xff;
        this.buffer[63] = bitLength & 0xff;
        this.compress();

        const output = new Uint8Array(32);
        for (let index = 0; index < 8; index += 1) {
            const base = index * 4;
            const word = this.state[index];
            output[base] = (word >>> 24) & 0xff;
            output[base + 1] = (word >>> 16) & 0xff;
            output[base + 2] = (word >>> 8) & 0xff;
            output[base + 3] = word & 0xff;
        }
        return output;
    }

    digestHex() {
        return Array.from(this.digestBytes(), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    digestBase64() {
        return bytesToBase64(this.digestBytes());
    }
}

export function bytesToBase64(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

export function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
}

export async function getLocalFileSize(path) {
    return Number(await invoke("get_file_size", { path }));
}

export async function readLocalChunk(path, offset, length) {
    // El comando Rust recibe `len`: Tauri no traduce `length` a `len`.
    const base64 = await invoke("read_file_chunk", { path, offset, len: length });
    return base64ToBytes(base64);
}

/** SHA-256 del archivo completo sin retener más que un bloque en memoria. */
export async function hashLocalFile(path, { onProgress = () => {}, chunkSize = LOCAL_CHUNK_BYTES } = {}) {
    const size = await getLocalFileSize(path);
    const hash = new Sha256();
    let offset = 0;
    while (offset < size) {
        const length = Math.min(chunkSize, size - offset);
        const bytes = await readLocalChunk(path, offset, length);
        if (!bytes.byteLength) {
            throw new Error("El archivo local cambió de tamaño durante el cálculo del hash.");
        }
        hash.update(bytes);
        offset += bytes.byteLength;
        onProgress(offset, size);
    }
    return { size, sha256Hex: hash.digestHex() };
}

/** Lee una parte y devuelve sus bytes junto con el SHA-256 parcial en base64. */
export async function readLocalPart(path, offset, length, { onProgress = () => {} } = {}) {
    const hash = new Sha256();
    const chunks = [];
    let read = 0;
    while (read < length) {
        const size = Math.min(LOCAL_CHUNK_BYTES, length - read);
        const bytes = await readLocalChunk(path, offset + read, size);
        if (!bytes.byteLength) {
            throw new Error("El archivo local cambió de tamaño durante la lectura de una parte.");
        }
        chunks.push(bytes);
        hash.update(bytes);
        read += bytes.byteLength;
        onProgress(read, length);
    }
    const part = new Uint8Array(length);
    let cursor = 0;
    for (const chunk of chunks) {
        part.set(chunk, cursor);
        cursor += chunk.byteLength;
    }
    return { bytes: part, checksumBase64: hash.digestBase64() };
}

// src/utils/modPlaceholder.js
//
// Genera una imagen de placeholder dinámica para mods, DLCs o proyectos
// del catálogo cuando no hay portada, logo ni multimedia subido.
// Devuelve un data URL SVG listo para usar como `src` de <img> o
// `background-image` en CSS. Sin dependencias externas, sin canvas,
// sin llamadas de red. Todo se renderiza en el navegador al instante.
//
// Uso:
//   import { generateModPlaceholderDataUrl } from './modPlaceholder.js';
//   const src = generateModPlaceholderDataUrl({
//     name: 'Syndicate: The Empire',
//     category: 'action',
//     accent: '#d9cd00',
//     width: 400,
//     height: 225,
//   });

const DEFAULT_WIDTH = 400;
const DEFAULT_HEIGHT = 225;
const DEFAULT_ACCENT = '#d9cd00';
const BG_COLOR = '#1a1a1a';
const PANEL_COLOR = '#252525';
const TEXT_COLOR = '#f0f0f0';
const SUBTEXT_COLOR = '#a0a0a0';

// Formas geométricas por categoría. No usa emojis ni fuentes externas;
// todo se dibuja con paths SVG para que se vea igual en cualquier SO.
const CATEGORY_ICONS = {
  action: 'M 180 40 L 220 100 L 180 160 L 140 100 Z',
  adventure: 'M 160 60 L 240 60 L 200 140 Z',
  rpg: 'M 170 80 Q 200 40 230 80 Q 200 120 170 80 Z',
  simulation: 'M 160 80 L 240 80 L 240 160 L 160 160 Z',
  strategy: 'M 200 60 L 230 100 L 270 100 L 210 140 L 230 140 L 230 180 L 170 180 L 170 140 L 130 140 L 170 100 Z',
  sports: 'M 200 50 A 50 50 0 1 1 200 150 A 50 50 0 1 1 200 50 Z',
  racing: 'M 160 60 L 240 60 L 230 100 L 210 100 L 210 140 L 230 140 L 220 180 L 180 180 L 170 140 L 150 140 L 150 100 L 170 100 Z',
  horror: 'M 200 50 L 230 80 L 200 110 L 170 80 Z',
  indie: 'M 180 60 L 220 60 L 220 100 L 180 100 Z M 190 70 L 210 70 M 190 80 L 210 80 M 190 90 L 210 90',
  utility: 'M 180 60 L 220 60 L 220 100 L 180 100 Z M 190 70 L 210 70 M 200 60 L 200 100',
  general: 'M 200 60 L 240 90 L 200 120 L 160 90 Z',
};

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Trunca el nombre para que quepa en una sola línea sin romper feo.
function fitName(name, maxChars = 28) {
  name = String(name || 'Sin nombre').trim();
  if (name.length <= maxChars) return name;
  return name.slice(0, maxChars - 1).trimEnd() + '…';
}

function hexToRgb(hex) {
  const m = String(hex || '').match(/^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i);
  if (!m) return { r: 30, g: 30, b: 30 };
  return {
    r: parseInt(m[1], 16),
    g: parseInt(m[2], 16),
    b: parseInt(m[3], 16),
  };
}

function darker(hex, factor = 0.6) {
  const { r, g, b } = hexToRgb(hex);
  return `rgb(${Math.round(r * factor)},${Math.round(g * factor)},${Math.round(b * factor)})`;
}

function lighter(hex, factor = 1.4) {
  const { r, g, b } = hexToRgb(hex);
  return `rgb(${Math.round(clamp(r * factor, 0, 255))},${Math.round(clamp(g * factor, 0, 255))},${Math.round(clamp(b * factor, 0, 255))})`;
}

/**
 * Genera un placeholder SVG para un mod sin arte.
 *
 * @param {Object} opts
 * @param {string} opts.name - Nombre del mod (se muestra centrado).
 * @param {string} [opts.category='general'] - Categoría para elegir el ícono.
 * @param {string} [opts.accent='#d9cd00'] - Color de acento del tema.
 * @param {number} [opts.width=400] - Ancho en px.
 * @param {number} [opts.height=225] - Alto en px.
 * @returns {string} SVG string (no es data URL todavía).
 */
export function generateModPlaceholder(opts = {}) {
  const name = fitName(opts.name);
  const category = String(opts.category || 'general').toLowerCase();
  const accent = opts.accent || DEFAULT_ACCENT;
  const width = Number(opts.width) || DEFAULT_WIDTH;
  const height = Number(opts.height) || DEFAULT_HEIGHT;
  const accentDark = darker(accent, 0.5);

  const iconPath = CATEGORY_ICONS[category] || CATEGORY_ICONS.general;
  const iconSize = Math.min(width, height) * 0.22;
  const cx = width / 2;
  const cy = height / 2 - 10;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${BG_COLOR}" />
        <stop offset="100%" stop-color="${darker(BG_COLOR, 0.85)}" />
      </linearGradient>
      <linearGradient id="accentGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${accent}" />
        <stop offset="100%" stop-color="${accentDark}" />
      </linearGradient>
      <filter id="softShadow" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur in="SourceAlpha" stdDeviation="6" />
        <feOffset dx="0" dy="4" result="offsetblur" />
        <feComponentTransfer>
          <feFuncA type="linear" slope="0.35" />
        </feComponentTransfer>
        <feMerge>
          <feMergeNode />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    </defs>

    <rect width="${width}" height="${height}" fill="url(#bg)" rx="12" ry="12" />

    <pattern id="lines" x="0" y="0" width="20" height="20" patternUnits="userSpaceOnUse">
      <path d="M 20 0 L 0 20" stroke="${lighter(BG_COLOR, 1.1)}" stroke-width="1" opacity="0.35" />
    </pattern>
    <rect width="${width}" height="${height}" fill="url(#lines)" rx="12" ry="12" />

    <rect x="${width * 0.12}" y="${height * 0.32}" width="${width * 0.76}" height="${height * 0.44}" fill="${PANEL_COLOR}" fill-opacity="0.85" rx="8" ry="8" />

    <circle cx="${cx}" cy="${cy}" r="${Math.min(width, height) * 0.16}" fill="url(#accentGrad)" filter="url(#softShadow)" />
    <path d="${iconPath}" fill="none" stroke="${BG_COLOR}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"
          transform="translate(${cx - iconSize / 2},${cy - iconSize / 2}) scale(${iconSize / 100})" />

    <text x="${width / 2}" y="${height * 0.78}" text-anchor="middle" fill="${TEXT_COLOR}" font-family="Bahnschrift, 'Segoe UI', sans-serif" font-size="${Math.min(width, height) * 0.055}" font-weight="600" letter-spacing="0.3">${escapeXml(name)}</text>

    <text x="${width - 18}" y="${height - 16}" text-anchor="end" fill="${SUBTEXT_COLOR}" font-family="Bahnschrift, 'Segoe UI', sans-serif" font-size="${Math.min(width, height) * 0.035}" opacity="0.7">${escapeXml(category.charAt(0).toUpperCase() + category.slice(1))}</text>
  </svg>`;
}

/**
 * Convierte el SVG de generateModPlaceholder en un data URL listo para `src`.
 * La codificación pasa por encodeURIComponent para soportar acentos y
 * caracteres fuera de ASCII (nombres de mods en español, etc.).
 */
export function generateModPlaceholderDataUrl(opts = {}) {
  const svg = generateModPlaceholder(opts);
  const encoded = btoa(unescape(encodeURIComponent(svg)));
  return `data:image/svg+xml;base64,${encoded}`;
}

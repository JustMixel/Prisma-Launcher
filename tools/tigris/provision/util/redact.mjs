const SECRET_PATTERNS = [
  /\btsec_[A-Za-z0-9_+\/=:-]{20,}/g,
  /\btid_[A-Za-z0-9_-]{20,}/g,
  /\bBearer\s+[A-Za-z0-9._-]+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /https?:\/\/[^\s"'<>]+/g,
  /ticket=[^\s&]+/gi,
  /X-Amz-[A-Za-z-]+=+[^\s&]+/gi,
];

export function redactText(value) {
  let text = String(value ?? "");
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, "[redacted]");
  return text.slice(0, 500);
}

export function redactValue(value, depth = 0) {
  if (value == null) return value;
  if (depth > 4) return "[depth]";
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redactValue(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) {
      if (/password|secret|token|authorization|cookie|set-cookie|email/i.test(k)) {
        out[k] = "[redacted]";
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return redactText(value);
}

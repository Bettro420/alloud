// Tiny structured logger. Redacts anything that looks like a secret before writing.

const SECRET_KEY = /(pass(word)?|secret|token|api[-_]?key|authorization|cookie|credential)/i;

function redact(v: unknown, depth = 0): unknown {
  if (depth > 4) return '[depth]';
  if (Array.isArray(v)) return v.map(x => redact(x, depth + 1));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>)
      .map(([k, val]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(val, depth + 1)]));
  }
  return v;
}

function emit(level: string, msg: string, ctx?: Record<string, unknown>) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...(ctx ? { ctx: redact(ctx) } : {}) });
  (level === 'error' ? console.error : console.log)(line);
}

export const log = {
  info: (m: string, c?: Record<string, unknown>) => emit('info', m, c),
  warn: (m: string, c?: Record<string, unknown>) => emit('warn', m, c),
  error: (m: string, c?: Record<string, unknown>) => emit('error', m, c),
};
export { redact };

// Minimal parser for Valve's KeyValues text format (libraryfolders.vdf, appmanifest_*.acf).

export type VdfValue = string | VdfObject;
export interface VdfObject { [key: string]: VdfValue }

export function parseVdf(text: string): VdfObject {
  let i = 0;
  const n = text.length;

  const skipWs = () => {
    for (;;) {
      while (i < n && /\s/.test(text[i]!)) i++;
      if (text.startsWith('//', i)) { while (i < n && text[i] !== '\n') i++; } else break;
    }
  };

  const readString = (): string => {
    if (text[i] === '"') {
      i++;
      let out = '';
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n) {
          const c = text[i + 1]!;
          out += c === 'n' ? '\n' : c === 't' ? '\t' : c; // \\ and \" and others -> literal char
          i += 2;
        } else out += text[i++];
      }
      if (i >= n) throw new Error('Unterminated string in VDF');
      i++;
      return out;
    }
    let out = '';
    while (i < n && !/[\s{}"]/.test(text[i]!)) out += text[i++];
    return out;
  };

  const readObject = (): VdfObject => {
    const obj: VdfObject = {};
    for (;;) {
      skipWs();
      if (i >= n) return obj;
      if (text[i] === '}') { i++; return obj; }
      const key = readString();
      skipWs();
      if (text[i] === '{') { i++; obj[key] = readObject(); }
      else obj[key] = readString();
    }
  };

  return readObject();
}

export function asObject(v: VdfValue | undefined): VdfObject | undefined {
  return v && typeof v === 'object' ? v : undefined;
}
export function asString(v: VdfValue | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

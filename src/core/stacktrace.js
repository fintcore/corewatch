/**
 * Minimal cross-browser stack parser.
 * Produces frames the console transport can print and the server can later
 * resolve against source maps. Best-effort: never throws.
 */

// An error message is part of the stack and can hold any text, so the input is
// bounded and every step below is linear.
const MAX_LINES = 100;
const MAX_LINE = 2048;
const POSITION_RE = /:(\d{1,10}):(\d{1,10})$/;

// Hermes (React Native) prints bytecode frames as "address at index.android.bundle".
const HERMES_ADDRESS_RE = /^address at /;

function toFrame(fn, file, line, col) {
  return {
    function: fn || '<anonymous>',
    filename: (file || '').replace(HERMES_ADDRESS_RE, ''),
    lineno: line ? parseInt(line, 10) : null,
    colno: col ? parseInt(col, 10) : null,
  };
}

/** Splits "file:line:col"; null when there is no position. */
function splitPosition(text) {
  const m = POSITION_RE.exec(text);
  return m && m.index > 0 ? { file: text.slice(0, m.index), line: m[1], col: m[2] } : null;
}

/** Chrome / Node / Edge: "at fnName (file:line:col)", "at file:line:col" or "at fnName (native)". */
function parseChromeLine(line) {
  if (!/^at\s/.test(line)) return null;
  const rest = line.slice(3).trim();
  const open = rest.indexOf(' (');
  const named = open > 0 && rest[rest.length - 1] === ')';
  const fn = named ? rest.slice(0, open).trim() : undefined;
  const place = named ? rest.slice(open + 2, -1) : rest;
  const position = splitPosition(place);
  if (position) return toFrame(fn, position.file, position.line, position.col);
  return place && place.indexOf(')') === -1 ? toFrame(fn, place) : null;
}

/** Firefox / Safari: "fnName@file:line:col" or "@file:line:col". */
function parseGeckoLine(line) {
  const position = splitPosition(line);
  if (!position) return null;
  const at = position.file.indexOf('@');
  if (at === -1 || at === position.file.length - 1) return toFrame(undefined, position.file, position.line, position.col);
  return toFrame(position.file.slice(0, at), position.file.slice(at + 1), position.line, position.col);
}

export function parseStack(stack) {
  if (!stack || typeof stack !== 'string') return [];

  const frames = [];
  for (const raw of stack.slice(0, MAX_LINES * MAX_LINE).split('\n', MAX_LINES)) {
    const line = raw.length > MAX_LINE ? '' : raw.trim();
    const frame = line && (parseChromeLine(line) || parseGeckoLine(line));
    if (frame) frames.push(frame);
  }
  return frames;
}

/** V8 repeats the message at the start of the stack: without it, its lines cannot pass for frames. */
function framesOf(err) {
  const { stack, message } = err;
  if (typeof stack !== 'string') return [];
  const at = typeof message === 'string' && message ? stack.slice(0, message.length + 200).indexOf(message) : -1;
  return parseStack(at === -1 ? stack : stack.slice(at + message.length));
}

/** Normalize anything thrown into { type, value, stack: frames[] }. */
export function normalizeError(err) {
  // Thrown non-Error (string, object, number...)
  if (!(err instanceof Error)) {
    let value;
    try {
      value = typeof err === 'string' ? err : JSON.stringify(err);
    } catch (_) {
      value = String(err);
    }
    return {
      type: 'Error',
      value: value || 'Unknown error',
      stack: [], 
    };
  }

  return {
    type: err.name || 'Error',
    value: err.message || String(err),
    stack: framesOf(err),
  };
}

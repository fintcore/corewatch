// Validator for the commit-msg hook (CommonJS, so it also runs in "type": "module" packages).
// Subjects must be "<gitmoji> <English imperative subject>", e.g. "✨ Add the security alerts view".
// Enable it once per clone:  git config core.hooksPath .githooks
// Skip it for one commit (only if you must): git commit --no-verify
'use strict';

const fs = require('fs');

// https://gitmoji.dev — compared without the emoji variation selector (U+FE0F), so "🔒" and "🔒️" both pass.
const GITMOJIS = [
  '🎨', '⚡️', '🔥', '🐛', '🚑️', '✨', '📝', '🚀', '💄', '🎉', '✅', '🔒️', '🔐', '🔖', '🚨', '🚧', '💚', '⬇️', '⬆️',
  '📌', '👷', '📈', '♻️', '➕', '➖', '🔧', '🔨', '🌐', '✏️', '💩', '⏪️', '🔀', '📦️', '👽️', '🚚', '📄', '💥', '🍱',
  '♿️', '💡', '🍻', '💬', '🗃️', '🔊', '🔇', '👥', '🚸', '🏗️', '📱', '🤡', '🥚', '🙈', '📸', '⚗️', '🔍️', '🏷️', '🌱',
  '🚩', '🥅', '💫', '🗑️', '🛂', '🩹', '🧐', '⚰️', '🧪', '👔', '🩺', '🧱', '🧑‍💻', '💸', '🧵', '🦺', '✈️', '🦖',
];
const strip = (s) => s.replace(/\uFE0F/g, '');
const ALLOWED = new Set(GITMOJIS.map(strip));

// Spanish words that give a subject away (English subjects never use them).
const SPANISH = /\b(agrega|agregar|añade|añadir|arregla|arreglar|corrige|corregir|actualiza|actualizar|elimina|eliminar|quita|quitar|cambia|cambiar|mejora|mejorar|limpia|limpiar|crea|crear|para|los|las|del|que|con|sin|por|una|uno|cuando|también|ahora|nuevo|nueva)\b/i;
const NON_ENGLISH_CHARS = /[áéíóúñ¿¡ÁÉÍÓÚÑ]/;
// "Added", "Fixes", "Updating"... instead of "Add", "Fix", "Update".
const NOT_IMPERATIVE = /^(added|adds|adding|fixed|fixes|fixing|updated|updates|updating|removed|removes|removing|changed|changes|changing|improved|improves|improving|created|creates|creating|refactored|refactors|refactoring|moved|moves|moving|renamed|renames|renaming|deleted|deletes|deleting)\b/i;

const file = process.argv[2];
const message = fs.readFileSync(file, 'utf8');
const subject = (message.split('\n').find((line) => line.trim() && !line.startsWith('#')) || '').trim();

// Commits git writes itself, and fixups for an interactive rebase.
if (/^(Merge |Revert "|fixup! |squash! |amend! )/.test(subject)) process.exit(0);

const fail = (reason, hint) => {
  console.error(`\n✖ Commit message rejected: ${reason}`);
  console.error(`  Subject: ${subject || '(empty)'}`);
  if (hint) console.error(`  ${hint}`);
  console.error('  Format:  <gitmoji> <English imperative subject>   e.g. "✨ Add the security alerts view"');
  console.error('  Gitmojis: https://gitmoji.dev\n');
  process.exit(1);
};

const glued = [...ALLOWED].find((g) => strip(subject).startsWith(g) && !/^\s/.test(strip(subject).slice(g.length)));
if (glued) fail('add a space after the gitmoji.');
const match = /^(\S+)\s(.+)$/u.exec(subject);
if (!match) fail('it must start with a gitmoji followed by a space.');
const [, emoji, text] = match;

if (!ALLOWED.has(strip(emoji))) {
  fail(`"${emoji}" is not a gitmoji.`, emoji.startsWith(':') ? 'Use the emoji itself (✨), not its :code:.' : 'Pick one from the list below.');
}
if (!/^[A-Z]/.test(text)) fail('the subject must start with a capital letter after the gitmoji.', `Try: "${emoji} ${text.charAt(0).toUpperCase()}${text.slice(1)}"`);
if (/\.$/.test(text)) fail('the subject must not end with a period.');
if (NON_ENGLISH_CHARS.test(text) || SPANISH.test(text)) fail('the subject must be in English.');
if (NOT_IMPERATIVE.test(text)) {
  const word = text.split(/\s/)[0];
  fail(`use the imperative mood ("Add", "Fix", "Update"), not "${word}".`);
}
if ([...subject].length > 100) fail(`the subject is ${[...subject].length} characters long; keep it under 100 and put details in the body.`);

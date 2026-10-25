#!/usr/bin/env node




'use strict';
const fs = require('fs');

function findDuplicateKeys(src) {
  const dupes = [];
  const stack = [];            
  let i = 0, line = 1;
  let expectKey = false;       

  const readString = () => {
    let out = '';
    i++;                       
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { out += src[i + 1]; i += 2; continue; }
      if (c === '"') { i++; return out; }
      if (c === '\n') line++;
      out += c; i++;
    }
    throw new Error(`unterminated string at line ${line}`);
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }

    if (c === '{') { stack.push(new Set()); expectKey = true; i++; continue; }
    if (c === '}') { stack.pop(); expectKey = false; i++; continue; }
    if (c === '[') { stack.push(null); expectKey = false; i++; continue; }
    if (c === ']') { stack.pop(); i++; continue; }

    if (c === ',') {
      expectKey = stack.length > 0 && stack[stack.length - 1] !== null;
      i++; continue;
    }
    if (c === ':') { expectKey = false; i++; continue; }

    if (c === '"') {
      const at = line;
      const s = readString();
      if (expectKey) {
        const set = stack[stack.length - 1];
        if (set) {
          if (set.has(s)) dupes.push({ key: s, line: at });
          else set.add(s);
        }
      }
      continue;
    }
    i++;                       
  }
  return dupes;
}

const path = process.argv[2];
if (!path) { console.error('usage: node check-dupes.js <file.json>'); process.exit(2); }
const src = fs.readFileSync(path, 'utf8');

try { JSON.parse(src); } catch (e) {
  console.error(`INVALID JSON: ${e.message}`); process.exit(1);
}

const dupes = findDuplicateKeys(src);
if (dupes.length) {
  console.error(`DUPLICATE KEYS (${dupes.length}):`);
  for (const d of dupes) console.error(`  "${d.key}"  line ${d.line}`);
  process.exit(1);
}
console.log('OK: valid JSON, no duplicate keys within any object');
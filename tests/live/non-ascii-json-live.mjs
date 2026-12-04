#!/usr/bin/env node
/**
 * Live check: tools that print project text as JSON survive a non-ASCII
 * character (the json library CODESYS ships fails on U+0080..U+00FF with
 * its default ensure_ascii=True; the script preamble wraps json.dumps).
 *
 *   node tests/live/non-ascii-json-live.mjs --exe "C:\Program Files\CODESYS 3.5.21.50\CODESYS\Common\CODESYS.exe" \
 *        --profile "CODESYS V3.5 SP21 Patch 5" --work C:\t\nonascii
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const exe = arg('exe');
const profile = arg('profile');
const work = arg('work');
if (!exe || !profile || !work) {
  console.error('usage: --exe <CODESYS.exe> --profile <profile> --work <dir>');
  process.exit(2);
}
const P = path.join(work, 'proj-\u7a0b\u5e8f-\u00e6\u00f8\u00e5', 'NonAscii.project');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.dirname(P), { recursive: true });
const ver = (exe.match(/CODESYS (\d+\.\d+\.\d+\.\d+)/) ?? [])[1];
if (ver) fs.writeFileSync(path.join(path.dirname(P), '.codesys-version'), `${ver}\n`);

const transport = new StdioClientTransport({ command: process.execPath, env: { ...process.env }, stderr: 'ignore',
  args: [path.join(repo, 'dist', 'bin.js'), '--codesys-path', exe, '--codesys-profile', profile, '--mode', 'persistent',
    '--no-auto-launch', '--no-keep-alive', '--ide-bridge', 'off', '--workspace', work] });
const client = new Client({ name: 'non-ascii-json-live', version: '1.0.0' });
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 });
  return { text: (r.content ?? []).map((c) => c.text ?? '').join('\n'), isError: !!r.isError };
};
const pp = { projectFilePath: P };
let failed = 0;
const check = (name, ok, note = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${note ? ' - ' + note.replace(/\s+/g, ' ').slice(0, 300) : ''}`);
};

try {
  await client.connect(transport);
  let r = await call('create_project', { filePath: P, deviceName: arg('device-name', 'CODESYS Control Win V3 x64') });
  check('create_project in a non-ASCII folder', !r.isError && fs.existsSync(P), r.isError ? r.text.slice(-300) : '');
  r = await call('create_pou', { ...pp, name: 'PRG_Temp', type: 'Program', language: 'ST', parentPath: 'Application',
    declarationCode: "PROGRAM PRG_Temp\nVAR\n\trTemp : REAL; // \u00b0C, \u00b5m\u00b2, \u00e6\u00f8\u00e5, \u7a0b\n\tsUnit : STRING := '\u00b0C';\nEND_VAR",
    implementationCode: 'rTemp := rTemp + 1.0; // \u00b0C per cycle' });
  check('create_pou with non-ASCII comments', !r.isError, r.isError ? r.text.slice(-300) : '');
  await call('add_pou_to_task', { ...pp, taskName: 'MainTask', pouName: 'PRG_Temp' });

  r = await call('find_references', { ...pp, name: 'rTemp' });
  fs.writeFileSync(path.join(work, 'find_references.txt'), r.text);
  check('find_references returns the lines', !r.isError && (r.text.includes('\u00b0C') || r.text.includes('\\u00b0C')) && !/Unicode(De|En)codeError/.test(r.text),
    r.text.slice(0, 300));
  r = await call('compile_project', pp);
  fs.writeFileSync(path.join(work, 'compile.txt'), r.text);
  check('compile_project reports counts', /\d+ error\(s\)/.test(r.text) && !/Unicode(De|En)codeError/.test(r.text), r.text.slice(0, 200));
  r = await call('get_compile_messages', pp);
  check('get_compile_messages returns', !/Unicode(De|En)codeError/.test(r.text), r.text.slice(0, 120));
  r = await call('list_applications', pp);
  check('list_applications', !r.isError, r.text.slice(0, 120));
  r = await call('rename_symbol', { ...pp, oldName: 'rTemp', newName: 'st' });
  check('rename_symbol refuses the new name st', /reserved/i.test(r.text), r.text.slice(0, 200));
} catch (e) {
  check('run', false, e.message);
} finally {
  try { await call('shutdown_codesys'); } catch { /* ignore */ }
  try { await client.close(); } catch { /* ignore */ }
}
process.exit(failed ? 1 : 0);

#!/usr/bin/env node
/**
 * Live probe: which names does the CODESYS compiler refuse as a variable name
 * or as an enumeration member, and do compile messages with a non-ASCII
 * character come back? Runs through the real MCP server (dist/bin.js).
 *
 *   node tests/live/reserved-names-probe.mjs --exe "C:\Program Files\CODESYS 3.5.21.50\CODESYS\Common\CODESYS.exe" \
 *        --profile "CODESYS V3.5 SP21 Patch 5" --work C:\t\probe\sp21 [--non-ascii-dir]
 *
 * One GVL per candidate variable name and one enumeration plus one user
 * program per candidate member, so an error names the object it came from.
 * --non-ascii-dir puts the project in a folder with a non-ASCII name.
 * Result: <work>/probe.json and a summary on stdout.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const exe = arg('exe');
const profile = arg('profile');
const work = arg('work');
const deviceName = arg('device-name', 'CODESYS Control Win V3 x64');
if (!exe || !profile || !work) {
  console.error('usage: --exe <CODESYS.exe> --profile <profile> --work <dir> [--non-ascii-dir] [--vars a,b] [--members a,b]');
  process.exit(2);
}
const list = (name, def) => (arg(name) ? arg(name).split(',').filter(Boolean) : def);

// Names NOT refused by the guard today. A name the guard already refuses
// cannot be created through the server, so it is not probed here.
const VAR_CANDIDATES = list('vars', [
  'ok1',
  // languages and IL instructions
  'st', 'il', 'ld', 'fbd', 'sfc', 'cfc', 'ldn', 'stn', 'cal', 'calc', 'calcn', 'ret', 'retc', 'retcn',
  'jmpc', 'jmpcn', 'andn', 'orn', 'xorn',
  // comparison operators
  'gt', 'ge', 'eq', 'ne', 'le', 'lt',
  // CODESYS words
  'params', 'param', 'ref', 'ini', 'null', 'final', 'override', 'class', 'end_class', 'using', 'namespace',
  'end_namespace', 'var_inst', 'var_generic', 'get', 'set', 'end_get', 'end_set', 'en', 'eno',
  // SFC and configuration
  'step', 'end_step', 'initial_step', 'transition', 'end_transition', 'from', 'configuration',
  'end_configuration', 'resource', 'end_resource', 'task', 'with', 'on', 'non_retain', 'overlap',
  'f_edge', 'r_edge', 'var_access',
  // more types and literals
  'ltod', 'ldt', 'char', 'wchar', 'xint', 'uxint', 'xword', 'pvoid', 'bit', 'any_elementary',
  'any_magnitude', 'any_unsigned', 'any_signed', 'any_derived', 'any_char', 'any_chars',
  // single letters next to the time suffixes
  'n', 'u', 'r', 'q', 'e', 'i', 'x', 'b', 'w', 'l',
]);
const MEMBER_CANDIDATES = list('members', [
  'Operator', 'Method', 'Property', 'Interface', 'Extends', 'Implements', 'Abstract', 'Final',
  'Public', 'Private', 'Protected', 'Internal', 'Action', 'Program', 'Min', 'Max', 'Sel', 'Mod',
  'Div', 'Not', 'Time', 'Date', 'Int', 'Bool', 'St', 'Params', 's', 't', 'ms', 'By', 'To', 'Of',
  'Exit', 'Return', 'Continue', 'Type', 'Struct', 'Union', 'Array', 'True', 'This', 'Super', 'At',
]);

const dirName = process.argv.includes('--non-ascii-dir') ? 'proj-\u7a0b\u5e8f-\u00e6\u00f8\u00e5' : 'proj';
const P = path.join(work, dirName, 'Probe.project');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.dirname(P), { recursive: true });
const ver = (exe.match(/CODESYS (\d+\.\d+\.\d+\.\d+)/) ?? [])[1];
if (ver) fs.writeFileSync(path.join(path.dirname(P), '.codesys-version'), `${ver}\n`);

const serverArgs = [path.join(repo, 'dist', 'bin.js'), '--codesys-path', exe, '--codesys-profile', profile,
  '--mode', 'persistent', '--no-auto-launch', '--no-keep-alive', '--ide-bridge', 'off', '--workspace', work];
const transport = new StdioClientTransport({ command: process.execPath, args: serverArgs, env: { ...process.env }, stderr: 'ignore' });
const client = new Client({ name: 'reserved-names-probe', version: '1.0.0' });
async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 900_000 });
  return { text: (r.content ?? []).map((c) => c.text ?? '').join('\n'), isError: !!r.isError };
}
const pp = { projectFilePath: P };
const APP = 'Application';
const out = { exe, project: P, vars: {}, members: {}, nonAscii: {} };
const log = (...a) => console.log(...a);

try {
  await client.connect(transport);
  let r = await call('create_project', { filePath: P, deviceName });
  if (r.isError) throw new Error(`create_project: ${r.text.slice(-600)}`);
  log(`project: ${P}`);
  r = await call('compile_project', pp);
  log(`baseline compile: isError=${r.isError} ${(r.text.match(/\d+ error\(s\)[^\n]*/) ?? [''])[0]}`);
  fs.writeFileSync(path.join(work, 'baseline.txt'), r.text);

  // --- non-ASCII in a compile message (issue: UnicodeDecodeError) ---------
  r = await call('create_pou', { ...pp, name: 'PRG_Deg', type: 'Program', language: 'ST', parentPath: APP,
    declarationCode: "PROGRAM PRG_Deg\nVAR\n\tnBad : INT := '\u00b0C';\n\tsUnit : STRING := '\u00b5m\u00b2 \u00e6\u00f8\u00e5 \u7a0b';\nEND_VAR",
    implementationCode: "nBad := '\u00b0C';\nsUnit := Undeclared\u00b0;\n" });
  if (r.isError) log(`create PRG_Deg refused: ${r.text.slice(0, 300)}`);
  // Only a called program is compiled in full; an unused one is just parsed.
  await call('add_pou_to_task', { ...pp, taskName: 'MainTask', pouName: 'PRG_Deg' });
  r = await call('compile_project', pp);
  fs.writeFileSync(path.join(work, 'nonascii-compile.txt'), r.text);
  out.nonAscii.compile = { isError: r.isError, unicodeError: /UnicodeDecodeError|UnicodeEncodeError/.test(r.text),
    hasDegree: r.text.includes('\u00b0'), counts: (r.text.match(/\d+ error\(s\)[^\n]*/) ?? [''])[0] };
  log(`non-ASCII compile_project: ${JSON.stringify(out.nonAscii.compile)}`);
  r = await call('get_compile_messages', pp);
  fs.writeFileSync(path.join(work, 'nonascii-messages.txt'), r.text);
  out.nonAscii.messages = { isError: r.isError, unicodeError: /UnicodeDecodeError|UnicodeEncodeError/.test(r.text),
    hasDegree: r.text.includes('\u00b0') };
  log(`non-ASCII get_compile_messages: ${JSON.stringify(out.nonAscii.messages)}`);
  r = await call('get_all_pou_code', pp);
  out.nonAscii.readBack = { degree: r.text.includes("'\u00b0C'"), cjk: r.text.includes('\u7a0b') };
  log(`non-ASCII read back from the project: ${JSON.stringify(out.nonAscii.readBack)}`);
  await call('delete_object', { ...pp, objectPath: 'Application/PRG_Deg' });

  // --- variable names -----------------------------------------------------
  for (const name of VAR_CANDIDATES) {
    const g = `GVL_v_${name}`;
    r = await call('create_gvl', { ...pp, name: g, parentPath: APP, declarationCode: `VAR_GLOBAL\n\t${name} : INT;\nEND_VAR` });
    out.vars[name] = { guard: r.isError ? 'refused' : 'passed', errors: [] };
    if (r.isError && !/reserved/i.test(r.text)) out.vars[name].guard = `error: ${r.text.slice(-200)}`;
  }
  // --- enumeration members ------------------------------------------------
  for (const name of MEMBER_CANDIDATES) {
    const e = `E_m_${name}`;
    out.members[name] = { guard: 'passed', errors: [] };
    r = await call('create_dut', { ...pp, name: e, dutType: 'Enumeration', parentPath: APP });
    if (r.isError) { out.members[name].guard = `create_dut error: ${r.text.slice(-200)}`; continue; }
    r = await call('set_pou_code', { ...pp, pouPath: `Application/${e}`,
      declarationCode: `TYPE ${e} :\n(\n\tFirst := 0,\n\t${name},\n\tLast\n);\nEND_TYPE` });
    if (r.isError && /reserved/i.test(r.text)) {
      // The guard refuses it. A line edit carries no TYPE header and is not
      // checked for members, so the name still reaches the compiler that way.
      out.members[name].guard = 'refused';
      await call('set_pou_code', { ...pp, pouPath: `Application/${e}`,
        declarationCode: `TYPE ${e} :\n(\n\tFirst := 0,\n\tLast\n);\nEND_TYPE` });
      r = await call('edit_text_lines', { ...pp, objectPath: `Application/${e}`, part: 'declaration',
        operations: [{ op: 'insert', line: 4, text: `\t${name},` }] });
    }
    if (r.isError) { out.members[name].guard += ` error: ${r.text.slice(-200)}`; continue; }
    r = await call('create_pou', { ...pp, name: `PRG_m_${name}`, type: 'Program', language: 'ST', parentPath: APP,
      declarationCode: `PROGRAM PRG_m_${name}\nVAR\n\teVal : ${e};\nEND_VAR`, implementationCode: `eVal := ${e}.${name};` });
    if (r.isError) out.members[name].guard += `; user program: ${r.text.slice(-200)}`;
  }

  // One program per use, each called from the task, so every candidate is
  // compiled in full and an error names the object of that candidate.
  for (const name of Object.keys(out.vars).filter((n) => out.vars[n].guard === 'passed')) {
    const p = `PRG_v_${name}`;
    await call('create_pou', { ...pp, name: p, type: 'Program', language: 'ST', parentPath: APP,
      declarationCode: `PROGRAM ${p}\nVAR\n\tnCopy : INT;\nEND_VAR`, implementationCode: `nCopy := GVL_v_${name}.${name};` });
    await call('add_pou_to_task', { ...pp, taskName: 'MainTask', pouName: p });
  }
  for (const name of Object.keys(out.members).filter((n) => !out.members[n].guard.includes('error'))) {
    await call('add_pou_to_task', { ...pp, taskName: 'MainTask', pouName: `PRG_m_${name}` });
  }

  r = await call('compile_project', pp);
  fs.writeFileSync(path.join(work, 'probe-compile.txt'), r.text);
  log(`probe compile: isError=${r.isError} ${(r.text.match(/\d+ error\(s\)[^\n]*/) ?? [''])[0]}`);
  // Reply lines look like "ERROR: <text> [<object>:<line>]".
  // Precompile errors (syntax) are in the message store, not always in the build reply.
  const all = await call('get_compile_messages', pp);
  fs.writeFileSync(path.join(work, 'probe-messages.txt'), all.text);
  for (const line of (r.text + '\n' + all.text).split(/\r?\n/)) {
    if (!/\bERROR\b/i.test(line)) continue;
    const text = line.slice(0, 200);
    for (const name of VAR_CANDIDATES) if (new RegExp(`\\b(GVL|PRG)_v_${name}\\b`).test(line)) out.vars[name].errors.push(text);
    for (const name of MEMBER_CANDIDATES) if (new RegExp(`\\b(E|PRG)_m_${name}\\b`).test(line)) out.members[name].errors.push(text);
  }
  const bad = (o) => Object.entries(o).filter(([, v]) => v.errors.length > 0).map(([k]) => k);
  out.summary = {
    varsRejectedByCompiler: bad(out.vars),
    varsRefusedByGuard: Object.entries(out.vars).filter(([, v]) => v.guard === 'refused').map(([k]) => k),
    membersRejectedByCompiler: bad(out.members),
    membersRefusedByGuard: Object.entries(out.members).filter(([, v]) => v.guard === 'refused').map(([k]) => k),
  };
  log(JSON.stringify(out.summary, null, 1));
} catch (e) {
  out.fatal = e.message;
  log(`FATAL ${e.message}`);
} finally {
  fs.writeFileSync(path.join(work, 'probe.json'), JSON.stringify(out, null, 1));
  try { await call('shutdown_codesys'); } catch { /* ignore */ }
  try { await client.close(); } catch { /* ignore */ }
}

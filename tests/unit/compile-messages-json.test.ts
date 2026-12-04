import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { progressPreamble } from '../../src/ipc';

// compile_project.py and get_compile_messages.py import scriptengine, so only
// their pure helpers are pulled out (by AST) and run under CPython.
//
// The json library CODESYS ships (ScriptLib, IronPython 2.7) raises
// UnicodeDecodeError on its ensure_ascii=True path for any str with a
// character in U+0080..U+00FF. One degree sign in a source line quoted by a
// build message hid every message and count (2026-10-15). The loader below
// gives json.dumps that behaviour, so a helper that still relies on
// ensure_ascii=True fails here as it does in CODESYS.
const scripts = ['compile_project.py', 'get_compile_messages.py']
  .map((f) => path.join(__dirname, '..', '..', 'src', 'scripts', f));
const KEEP = ['_coerce_for_json', '_count_severity', '_ascii_json', '_dump_messages', '_render_messages_block'];
const loader = [
  'import ast, json, re, sys',
  'long = int',
  '_JSON_INT64_MAX = 9223372036854775807',
  'src = open(sys.argv[1], encoding="utf-8").read()',
  `keep = ${JSON.stringify(KEEP)}`,
  'mod = ast.Module(body=[n for n in ast.parse(src).body if isinstance(n, ast.FunctionDef) and n.name in keep], type_ignores=[])',
  'exec(compile(mod, "messages", "exec"))',
  '_real_dumps = json.dumps',
  'def _scriptlib_dumps(obj, **kw):',
  '    if kw.get("ensure_ascii", True) and re.search(u"[\\x80-\\xff]", _real_dumps(obj, ensure_ascii=False, default=str)):',
  '        raise UnicodeDecodeError("unknown", b"\\xb0", 0, 1, "Unable to translate bytes [B0]")',
  '    return _real_dumps(obj, **kw)',
  'json.dumps = _scriptlib_dumps',
].join('\n');

function render(script: string, entriesPy: string) {
  const code = `${loader}\nj, e, w, i, o = _render_messages_block(${entriesPy})\nsys.stdout.write(_real_dumps({"json": j, "counts": [e, w, i, o]}))`;
  const r = spawnSync('python', ['-c', code, script], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const start = r.stdout.lastIndexOf('{"json"');
  return JSON.parse(r.stdout.slice(start)) as { json: string; counts: number[] };
}

describe.each(scripts)('message rendering in %s', (script) => {
  it('returns messages that quote a non-ASCII character', () => {
    const out = render(script, String.raw`[
      {"severity": "error", "text": u"Cannot convert type 'STRING(2)' to type 'INT': '°C'", "object": "PRG"},
      {"severity": "warning", "text": u"µm² æøå 程 \U0001F600"},
    ]`);
    expect(out.counts).toEqual([1, 1, 0, 0]);
    // ASCII only on the wire, the characters come back on parse.
    expect(/^[\x20-\x7e]*$/.test(out.json)).toBe(true);
    const messages = JSON.parse(out.json);
    expect(messages[0].text).toContain("'°C'");
    expect(messages[1].text).toBe('µm² æøå 程 \u{1F600}');
  });

  it('keeps plain ASCII messages unchanged', () => {
    const out = render(script, '[{"severity": "info", "text": "Build complete", "line": 3}]');
    expect(JSON.parse(out.json)).toEqual([{ severity: 'info', text: 'Build complete', line: 3 }]);
    expect(out.counts).toEqual([0, 0, 1, 0]);
  });

  it('serializes one by one when a single message cannot be serialized', () => {
    const out = render(script, String.raw`(lambda bad: [
      {"severity": "error", "text": u"first °"},
      {"severity": "warning", "text": bad},
      {"severity": "error", "text": "third"},
    ])(type("Bad", (object,), {"__str__": lambda self: (_ for _ in ()).throw(ValueError("no text"))})())`);
    expect(out.counts).toEqual([2, 1, 0, 0]);
    const messages = JSON.parse(out.json);
    expect(messages).toHaveLength(3);
    expect(messages[0].text).toBe('first °');
    expect(messages[1]).toEqual({ severity: 'warning', text: '(message could not be serialized: ValueError)' });
    expect(messages[2].text).toBe('third');
  });
});

describe('the two copies of the message helpers', () => {
  it('are identical', () => {
    const block = (file: string) => {
      const s = fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');
      return s.slice(s.indexOf('def _ascii_json('), s.indexOf('\n\n\n', s.indexOf('def _render_messages_block(')));
    };
    expect(block(scripts[0]).length).toBeGreaterThan(500);
    expect(block(scripts[0])).toBe(block(scripts[1]));
  });
});

// Every script gets the preamble in front of it. Its second part wraps
// json.dumps, because the same library error hits any tool that prints a
// source line, a device name or a comment as JSON (find_references,
// monitor_variables, scan_network_devices, ...).
describe('script preamble: json.dumps is safe for every script', () => {
  const run = (body: string) => {
    const code = [
      'import json, re, sys',
      '_lib_dumps = json.dumps',
      'def _scriptlib_dumps(obj, *a, **kw):',
      '    if kw.get("ensure_ascii", True) and re.search(u"[\\x80-\\xff]", _lib_dumps(obj, ensure_ascii=False)):',
      '        raise UnicodeDecodeError("unknown", b"\\xb0", 0, 1, "Unable to translate bytes [B0]")',
      '    return _lib_dumps(obj, *a, **kw)',
      'json.dumps = _scriptlib_dumps',
      progressPreamble('C:\\temp\\progress.txt'),
      body,
    ].join('\n');
    const r = spawnSync('python', ['-c', code], { encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };

  it('returns ASCII JSON that parses back to the same text', () => {
    const out = run(String.raw`sys.stdout.write(json.dumps({"line": u"rTemp : REAL; // \u00b0C \u7a0b \U0001F600", "n": 3}, indent=2))`);
    expect(/^[\x0a\x0d\x20-\x7e]*$/.test(out)).toBe(true);
    expect(JSON.parse(out)).toEqual({ line: 'rTemp : REAL; // \u00b0C \u7a0b \u{1F600}', n: 3 });
  });

  it('leaves ensure_ascii=False calls alone and installs only once', () => {
    const out = run(String.raw`first = json.dumps
_mcp_install_safe_json()
sys.stdout.write(json.dumps([json.dumps is first, json.dumps(u"\u00b0", ensure_ascii=False) == u'"\u00b0"']))`);
    expect(JSON.parse(out)).toEqual([true, true]);
  });
});

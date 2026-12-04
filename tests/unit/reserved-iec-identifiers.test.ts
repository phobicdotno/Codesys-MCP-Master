import { describe, it, expect } from 'vitest';
import { enumMemberNames, findReservedIecIdentifiers, findReservedIecIdentifiersInOps } from '../../src/server';

// Guard against IEC 61131-3 reserved words used as variable names in
// declarationCode. Found the hard way: `by : BYTE;` (FOR..BY keyword)
// compiles a red error in CODESYS but used to sail straight through the
// MCP into the binary project.

describe('findReservedIecIdentifiers', () => {
  it('flags the FOR..BY keyword regardless of case', () => {
    for (const name of ['by', 'By', 'BY']) {
      const warnings = findReservedIecIdentifiers(`VAR\n    ${name} : BYTE;\nEND_VAR`);
      expect(warnings, name).toHaveLength(1);
      expect(warnings[0]).toContain('reserved keyword');
    }
  });

  it('flags control-flow, type, operator, and OOP keywords', () => {
    for (const name of ['if', 'to', 'of', 'do', 'and', 'or', 'not', 'mod',
                        'array', 'pointer', 'string', 'time', 'true', 'this',
                        'super', 'at', 'retain', 'type', 'exit', 'return']) {
      const warnings = findReservedIecIdentifiers(`VAR\n    ${name} : INT;\nEND_VAR`);
      expect(warnings, name).toHaveLength(1);
    }
  });

  it('keeps the original case-sensitive time-suffix identifiers', () => {
    expect(findReservedIecIdentifiers('VAR\n    ms : INT;\nEND_VAR')).toHaveLength(1);
    expect(findReservedIecIdentifiers('VAR\n    S : BOOL;\nEND_VAR')).toHaveLength(1);
    // 'Ms' is not in the case-sensitive suffix set and is not a keyword
    expect(findReservedIecIdentifiers('VAR\n    Ms : INT;\nEND_VAR')).toHaveLength(0);
  });

  it('checks every name in a comma-separated declaration list', () => {
    const warnings = findReservedIecIdentifiers('VAR\n    ok1, by, ok2 : BYTE;\nEND_VAR');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("'by'");
  });

  it('does not flag ordinary names, type usages, or member access', () => {
    expect(findReservedIecIdentifiers([
      'FUNCTION_BLOCK FB_Test',
      'VAR_INPUT',
      '    ByteCount : UDINT;      // contains "by" as prefix - fine',
      '    Config    : ST_Config;',
      '    Values    : ARRAY[0..7] OF INT;',
      'END_VAR',
    ].join('\n'))).toHaveLength(0);
  });

  it('flags CODESYS compiler operator names in any casing (sIn/SIN gap, 2026-09-07)', () => {
    for (const name of ['sIn', 'SIN', 'sin', 'diV', 'DIV', 'min', 'Max', 'abs', 'sel', 'Limit', 'trunc', 'shl']) {
      const warnings = findReservedIecIdentifiers(`VAR
    ${name} : INT;
END_VAR`);
      expect(warnings, name).toHaveLength(1);
      expect(warnings[0]).toContain('operator');
    }
  });

  it('does not flag library-function names (LEN/MID shadow, not compiler tokens)', () => {
    expect(findReservedIecIdentifiers(`VAR
    len : INT;
    mid : INT;
END_VAR`)).toHaveLength(0);
    // names merely containing an operator are fine
    expect(findReservedIecIdentifiers(`VAR
    sInput : STRING;
    diValue : DINT;
END_VAR`)).toHaveLength(0);
  });

  it('handles AT %address declarations', () => {
    expect(findReservedIecIdentifiers('VAR\n    by AT %QB0 : BYTE;\nEND_VAR')).toHaveLength(1);
    expect(findReservedIecIdentifiers('VAR\n    xOut AT %QX0.0 : BOOL;\nEND_VAR')).toHaveLength(0);
  });

  it('returns empty for empty/undefined input', () => {
    expect(findReservedIecIdentifiers(undefined)).toHaveLength(0);
    expect(findReservedIecIdentifiers('')).toHaveLength(0);
  });
});

// Enumeration members have no `: <type>`, so the variable scan never saw
// them: `TYPE e : (Operator, Method);` reached the project and failed at the
// first use with "'Method' is no component of 'e'" (2026-10-15).
describe('enumeration members', () => {
  it('lists the member names of an enumeration', () => {
    expect(enumMemberNames([
      "{attribute 'qualified_only'}",
      'TYPE E_Mode :',
      '(',
      '    Idle := 0,   // Method, as a comment',
      '    Running := (1 + 1),',
      '    Stopped (* Property *)',
      ') INT := Idle;',
      'END_TYPE',
    ].join('\n'))).toEqual(['Idle', 'Running', 'Stopped']);
  });

  it('flags a keyword or operator used as a member, in any casing', () => {
    for (const name of ['Method', 'PROPERTY', 'interface', 'Extends', 'Implements', 'Abstract',
                        'Public', 'Private', 'Protected', 'Internal', 'Min', 'By']) {
      const warnings = findReservedIecIdentifiers(`TYPE E_x :\n(\n    Operator,\n    ${name} := 4,\n    Last\n);\nEND_TYPE`);
      expect(warnings, name).toHaveLength(1);
      expect(warnings[0]).toContain(`'${name}'`);
    }
  });

  it('accepts ordinary members, and a keyword that is only the base type or the default', () => {
    expect(findReservedIecIdentifiers('TYPE E_x : (Operator, Engine, MethodA) INT := Operator;\nEND_TYPE')).toHaveLength(0);
  });

  it('does not take a subrange or a structure for an enumeration', () => {
    expect(enumMemberNames('TYPE T_Range : INT (0..10);\nEND_TYPE')).toEqual([]);
    expect(enumMemberNames('TYPE ST_x :\nSTRUCT\n    a : INT;\nEND_STRUCT\nEND_TYPE')).toEqual([]);
  });
});

describe('edit_text_lines operations', () => {
  it('checks inserted and replaced declaration text only', () => {
    const ops = [
      { op: 'insert', text: '    by : BYTE;' },
      { op: 'replace', text: '    nOk : INT;' },
      { op: 'delete' },
    ];
    expect(findReservedIecIdentifiersInOps('declaration', ops)).toHaveLength(1);
    expect(findReservedIecIdentifiersInOps('implementation', ops)).toHaveLength(0);
    expect(findReservedIecIdentifiersInOps(undefined, ops)).toHaveLength(0);
    expect(findReservedIecIdentifiersInOps('declaration', [{ op: 'delete' }])).toHaveLength(0);
  });
});

// Names found by the live sweep on SP21 Patch 5 (tests/live/reserved-names-probe.mjs).
describe('words the SP21 compiler refuses (sweep 2026-12-04)', () => {
  const refused = ['st', 'ld', 'ldn', 'stn', 'cal', 'calc', 'calcn', 'ret', 'retc', 'retcn', 'jmpc', 'jmpcn',
                   'andn', 'orn', 'xorn', 'gt', 'ge', 'eq', 'ne', 'le', 'lt', 'params', 'ini', 'final',
                   'var_inst', 'var_generic', 'from', 'ltod', 'ldt', 'r', 's'];
  it('flags each of them as a variable name, in any casing', () => {
    for (const name of refused) {
      for (const n of [name, name.toUpperCase(), name[0].toUpperCase() + name.slice(1)]) {
        expect(findReservedIecIdentifiers(`VAR_GLOBAL\n\t${n} : INT;\nEND_VAR`), n).toHaveLength(1);
      }
    }
  });

  it('accepts the names the compiler accepted', () => {
    for (const name of ['il', 'fbd', 'sfc', 'cfc', 'ref', 'null', 'override', 'class', 'using', 'namespace',
                        'get', 'set', 'en', 'eno', 'step', 'transition', 'task', 'with', 'on', 'char',
                        'n', 'u', 'q', 'e', 'i', 'x', 'b', 'w', 'l', 'param', 'stValue', 'params1']) {
      expect(findReservedIecIdentifiers(`VAR_GLOBAL\n\t${name} : INT;\nEND_VAR`), name).toHaveLength(0);
    }
  });

  it('flags St, Params and s as enumeration members, but not t or ms', () => {
    const members = (list: string) => findReservedIecIdentifiers(`TYPE E_x : (${list});\nEND_TYPE`);
    expect(members('First, St, Params, s, Final')).toHaveLength(4);
    expect(members('First, t, ms, Operator')).toHaveLength(0);
  });
});

describe('comments are not declarations', () => {
  it('ignores a comment line that looks like one', () => {
    expect(findReservedIecIdentifiers([
      'VAR_INPUT',
      '    (* Inputs:',
      '       s : set, seconds',
      '       r : reset input *)',
      '    xSet : BOOL; // from : source',
      'END_VAR',
    ].join('\n'))).toHaveLength(0);
  });
});

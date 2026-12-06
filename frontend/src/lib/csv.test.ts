import { describe, it, expect } from 'vitest';
import { csvCell, parseCsv, toCsv } from './csv';

describe('csvCell / toCsv', () => {
  it('quotes every field, doubles quotes, and maps null/undefined to empty', () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
    expect(csvCell(3)).toBe('"3"');
  });

  it('neutralizes formula-looking cells', () => {
    for (const v of ['=1+1', '+SUM(A1)', '-2', '@cmd', '  =x', '\tfoo']) {
      expect(csvCell(v).startsWith(`"'`)).toBe(true);
    }
    expect(csvCell('Hello')).toBe('"Hello"');
  });

  it('round-trips through parseCsv, including commas, quotes and newlines', () => {
    const rows = [['Name', 'Note'], ['Doe, Jane', 'Line 1\nLine "2"']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe('parseCsv', () => {
  it('handles quoted fields, escaped quotes, CRLF, BOM and blank lines', () => {
    const input = '﻿url,first,company\r\n"https://x/in/a","Jane ""JJ""","Acme, Inc"\r\n\r\nhttps://x/in/b,Bob,"Multi\nline"\n';
    expect(parseCsv(input)).toEqual([
      ['url', 'first', 'company'],
      ['https://x/in/a', 'Jane "JJ"', 'Acme, Inc'],
      ['https://x/in/b', 'Bob', 'Multi\nline']
    ]);
  });

  it('keeps empty trailing fields and parses a final line without newline', () => {
    expect(parseCsv('a,b,\n1,,3')).toEqual([['a', 'b', ''], ['1', '', '3']]);
  });
});

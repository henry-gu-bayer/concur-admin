import { describe, expect, it } from 'vitest';
import { parseReportIdCsv, parseReportIdFile, parseReportIdText, REPORT_BATCH_MAX_IDS } from './reportBatchInput';

describe('parseReportIdText', () => {
  it('splits on newlines, commas, semicolons, tabs, and spaces', () => {
    expect(parseReportIdText('A1\r\nB2, C3;D4\tE5  F6').ids).toEqual(['A1', 'B2', 'C3', 'D4', 'E5', 'F6']);
  });

  it('strips a BOM, keeps $, and dedupes in first-seen order', () => {
    const parsed = parseReportIdText('\uFEFFgWk$1\nB\ngWk$1\nB');
    expect(parsed).toMatchObject({ ids: ['gWk$1', 'B'], duplicates: 2, invalid: [], overCap: false });
  });

  it('marks path/query characters and over-long tokens invalid', () => {
    const parsed = parseReportIdText(`ok a/b c\\d e?f g#h ${'x'.repeat(65)}`);
    expect(parsed.ids).toEqual(['ok']);
    expect(parsed.invalid).toEqual(['a/b', 'c\\d', 'e?f', 'g#h', 'x'.repeat(65)]);
  });

  it('flags lists over the cap', () => {
    const text = Array.from({ length: REPORT_BATCH_MAX_IDS + 1 }, (_, i) => `R${i}`).join('\n');
    expect(parseReportIdText(text).overCap).toBe(true);
    expect(parseReportIdText('R1').overCap).toBe(false);
  });
});

describe('parseReportIdCsv', () => {
  it('uses the Report ID column when the header names it', () => {
    const csv = 'Owner,Report ID,Total\r\nalice,R1,10\r\nbob,R2,20\r\n';
    expect(parseReportIdCsv(csv).ids).toEqual(['R1', 'R2']);
  });

  it.each(['ReportID', 'report_id', 'ID'])('recognises the %s header', (name) => {
    expect(parseReportIdCsv(`Name,${name}\nx,R1\n`).ids).toEqual(['R1']);
  });

  it('falls back to the first column without a header', () => {
    expect(parseReportIdCsv('R1,ignored\nR2,ignored\n\n').ids).toEqual(['R1', 'R2']);
  });

  it('handles quoted cells with commas and escaped quotes', () => {
    const csv = 'Report ID,Note\n"R1","a, b"\n"R2","say ""hi"""\n';
    expect(parseReportIdCsv(csv).ids).toEqual(['R1', 'R2']);
  });
});

describe('parseReportIdFile', () => {
  it('dispatches on the file extension', () => {
    expect(parseReportIdFile('ids.CSV', 'Report ID,x\nR1,y').ids).toEqual(['R1']);
    expect(parseReportIdFile('ids.txt', 'R1 R2').ids).toEqual(['R1', 'R2']);
  });
});

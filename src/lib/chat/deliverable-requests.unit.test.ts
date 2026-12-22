import { describe, it, expect } from 'vitest';
import { detectDeliverableRequest, deliverableNote, isUnsupportedDocumentFormat } from './deliverable-requests';

describe('deliverable requests (Agent 4 S3: "offer, then nothing")', () => {
  it('a plan asked for as a PDF is a file request with a day count', () => {
    expect(detectDeliverableRequest('Give me a 90-day plan as a PDF')).toEqual({ wantsFile: true, format: 'PDF', dayPlan: 90 });
    expect(detectDeliverableRequest('Can you put together a capability statement in Word?')).toMatchObject({ wantsFile: true, format: 'WORD' });
    expect(detectDeliverableRequest('Turn this into an Excel spreadsheet report')).toMatchObject({ wantsFile: true, format: 'EXCEL' });
    expect(detectDeliverableRequest('Create a checklist for SAM registration')).toEqual({ wantsFile: false, format: null, dayPlan: null });
    expect(detectDeliverableRequest('Make a summary of these as a PDF')).toMatchObject({ wantsFile: true, format: 'PDF' });
    expect(detectDeliverableRequest('Write me a 60-day plan')).toEqual({ wantsFile: false, format: null, dayPlan: 60 });
  });
  it('"export … to <format>" with a deliverable is a file request; an N-day roadmap/timeline carries its day count', () => {
    expect(detectDeliverableRequest('Export this plan to Word')).toMatchObject({ wantsFile: true, format: 'WORD' });
    expect(detectDeliverableRequest('Make me a 60-day roadmap')).toMatchObject({ dayPlan: 60 });
    expect(detectDeliverableRequest('Give me a 30-day timeline as a PDF')).toMatchObject({ dayPlan: 30, wantsFile: true });
  });
  it('Agent 4 false triggers are NEVER deliverable requests (uploads, export control, SAM downloads, weak nouns)', () => {
    for (const t of [
      'Can you summarize the attachment I uploaded?',
      'Are there export control compliance contracts?',
      'Find export-controlled items opportunities',
      'Can you download the solicitation documents for W912PL?',
      'check the schedule for the industry day',
      'give me a summary of the Navy market',
      'help with my strategy for DLA',
      'export this to excel',
    ]) expect(detectDeliverableRequest(t), t).toBeNull();
  });
  it('the noun must be the OBJECT of the verb (Codex pre-check): a date "for the acquisition plan" is not a plan', () => {
    expect(detectDeliverableRequest("Give me the due date for the agency's acquisition plan")).toBeNull();
    expect(detectDeliverableRequest('I need the contact for the DLA small business report')).toBeNull();
    expect(detectDeliverableRequest('Send me the link about the strategy as a PDF')).toBeNull();
  });
  it('a FORMAT as the object is a file request (Codex pre-check): "Make me a PDF of the answer above"', () => {
    expect(detectDeliverableRequest('Make me a PDF of the answer above')).toMatchObject({ wantsFile: true, format: 'PDF' });
    expect(detectDeliverableRequest('Can you create a Word doc with those contacts?')).toMatchObject({ wantsFile: true, format: 'WORD' });
  });
  it('dated phases only when ONE duration is named; several durations get no dates, never a wrong one (Codex P0s)', () => {
    expect(detectDeliverableRequest('Write me a 7-day plan')).toMatchObject({ dayPlan: 7 });
    expect(detectDeliverableRequest('Draft a checklist for reviewing our 90-day plan')).toMatchObject({ dayPlan: null });
    // The negated clause is dropped, so the request left is the 30-day plan.
    expect(detectDeliverableRequest('Do not write a 90-day plan. Write a 30-day plan instead.')).toMatchObject({ dayPlan: 30 });
    for (const t of [
      'Replace the 90-day plan with a 30-day plan',
      'Replace the 90-day plan with a 30-day one',
      'Replace the 90-day plan with a 7-day plan',
      'Instead of the 90-day plan, write a 30-day plan',
      'Write a 30-day plan and compare it with our old 90-day plan',
      'Write a 30-day plan and tell me whether to replace the old plan with a 90-day plan',
      'Replace the 90-day plan with a 30-day version',
      'Write a 90-day plan with a 14 day turnaround on every task',
    ]) {
      expect(detectDeliverableRequest(t), t).toMatchObject({ dayPlan: null });
    }
  });
  it('a duration on a plan that is NOT the object never makes a plan (Codex): the due date for the agency\'s 90-day plan', () => {
    expect(detectDeliverableRequest("Give me the due date for the agency's 90-day plan")).toBeNull();
  });
  it('a format the customer uploaded is a source, not the output (Codex)', () => {
    expect(detectDeliverableRequest('Write a checklist based on the instructions in a PDF I uploaded')).toMatchObject({ wantsFile: false, format: null });
  });
  it('a document asked for in a format is a deliverable; a SAM document is not (Codex)', () => {
    expect(detectDeliverableRequest('Draft a document about our bidding process as a PDF')).toMatchObject({ wantsFile: true, format: 'PDF' });
    expect(detectDeliverableRequest('Send me the document for W912PL26Q0042')).toBeNull();
  });
  it('a concept question followed by a request still delivers (Codex): "What is a capability statement? Draft one for me as a PDF"', () => {
    expect(detectDeliverableRequest('What is a capability statement? Draft one for me as a PDF')).toMatchObject({ wantsFile: true, format: 'PDF' });
    expect(detectDeliverableRequest('What is a 90-day plan?')).toBeNull();
  });
  it('a format that is the SOURCE is not the output (Codex): "based on a PDF I uploaded"', () => {
    expect(detectDeliverableRequest('Write a checklist based on a PDF I uploaded')).toMatchObject({ wantsFile: false, format: null });
  });
  it('a format word naming a tool is not a file request (Codex): "in a PDF viewer"', () => {
    expect(detectDeliverableRequest('Write a checklist for reviewing bids in a PDF viewer')).toMatchObject({ wantsFile: false, format: null });
    expect(detectDeliverableRequest('Write a checklist in a PDF file')).toMatchObject({ wantsFile: true, format: 'PDF' });
  });
  it('questions ABOUT a deliverable and ordinary questions are not requests', () => {
    expect(detectDeliverableRequest('What is a 90-day plan?')).toBeNull();
    expect(detectDeliverableRequest('Who are the top buyers in Texas?')).toBeNull();
  });
  it('the note says one line about the file, then deliver; never offer-only', () => {
    const n = deliverableNote('Give me a 90-day plan as a PDF', '2030-11-17')!;
    expect(n).toContain('Never offer without delivering');
    expect(n).toMatch(/ONE short line/);
    expect(n).toMatch(/Do NOT stop after saying you can't/);
    expect(n).toMatch(/by title and solicitation number/);
  });
  it('a dated plan starts on the customer’s start date, else today; no precomputed phase dates (Codex P0s)', () => {
    const n = deliverableNote('Give me a 90-day plan as a PDF', '2030-11-17')!;
    expect(n).toContain('It is a dated plan');
    expect(n).toContain('start today (2030-11-17)');
    expect(n).not.toMatch(/\(days \d+–\d+\)/);
    for (const t of ['Replace the 90-day plan with a thirty-day plan', 'Write a 90-day plan starting January 1, 2031', 'Write a two-week plan']) {
      const note = deliverableNote(t, '2030-11-17')!;
      expect(note, t).toContain('Start on the start date the customer gave');
      expect(note, t).not.toMatch(/\(days \d+–\d+\)|It is a \d+-day plan/);
    }
  });
  it('final pre-check P1s: dated line only for a produced plan; negation stops at "but"; last output format wins', () => {
    expect(deliverableNote('Draft a checklist for reviewing our 90-day plan', '2030-11-17') ?? '').not.toContain('It is a dated plan');
    expect(detectDeliverableRequest("Don't write a memo, but make me a checklist")).toMatchObject({ wantsFile: false });
    expect(detectDeliverableRequest('Write a checklist based on instructions in a PDF from SAM and save it as Word')).toMatchObject({ wantsFile: true, format: 'WORD' });
  });
  it('market research / market reports and retrieved reports are owned elsewhere: no note (Reviewer B, required)', () => {
    for (const t of [
      'Give me a market research report on drones for the Army',
      'Write a comprehensive market research report for janitorial in Florida',
      'Can you give me the report for W912PL?',
    ]) {
      expect(detectDeliverableRequest(t), t).toBeNull();
      expect(deliverableNote(t, '2030-11-17'), t).toBeNull();
    }
    // Main's isMarketResearchRequest routes ANY "write/make … a report" to the packaged report, so the note defers to it.
    expect(detectDeliverableRequest('Write me a report on our pipeline as a PDF')).toBeNull();
    // A non-report deliverable still fires.
    expect(detectDeliverableRequest('Write me a checklist for our pipeline as a PDF')).toMatchObject({ wantsFile: true });
  });
  it('#3030 (1): a deliverable ABOUT market research still gets the note; producing market research itself does not', () => {
    for (const t of [
      'Make me a checklist for conducting market research',
      'Write a plan for doing market research on the VA',
      'Draft a 30-day plan to run market research with three agencies',
    ]) {
      expect(detectDeliverableRequest(t), t).not.toBeNull();
      expect(deliverableNote(t, '2030-11-17') ?? '', t).toContain('DELIVERABLE REQUESTED');
    }
    for (const t of [
      'Give me market research on HVAC in Texas',
      'Give me a market analysis for cybersecurity at DHS',
      'Make me a market study on drones',
      'Build me a market research report on janitorial',
    ]) {
      expect(detectDeliverableRequest(t), t).toBeNull();
    }
  });
  it('#3030 (2): a file-capable caller still gets the deliver-now rule for an in-chat deliverable, without the "cannot attach" line', () => {
    const note = deliverableNote('Write me a 90-day plan', '2030-11-17', { fileCapable: true }) ?? '';
    expect(note).toContain('DELIVERABLE REQUESTED');
    expect(note).toContain('Write the complete deliverable now');
    expect(note).not.toMatch(/cannot create or attach files/);
    // A file the document tool can produce stays owned by the document flow (create_document): no note.
    expect(deliverableNote('Give me a 90-day plan as a PDF', '2030-11-17', { fileCapable: true })).toBeNull();
    // A caller without files is unchanged.
    expect(deliverableNote('Give me a 90-day plan as a PDF', '2030-11-17') ?? '').toMatch(/cannot create or attach files/);
  });
  it('negation ends at a colon too (Reviewer B fold-in): "Don\'t just outline it: write a 90-day plan"', () => {
    expect(detectDeliverableRequest("Don't just outline it: write a 90-day plan")).toMatchObject({ dayPlan: 90 });
  });
  it('no computed end date either: the optional anchor was dropped after it misread "thirty-day" / "starting tomorrow" (Codex P0s)', () => {
    for (const t of ['Write me a 90-day plan', 'Replace the 90-day plan with a thirty-day plan', 'Write a 90-day plan starting tomorrow']) {
      expect(deliverableNote(t, '2030-11-17') ?? '', t).not.toMatch(/\bends \d{4}-\d{2}-\d{2}\b|\(days \d+–\d+\)/);
    }
  });
  it('a negated request produces nothing (Codex): "Do not write a 90-day plan. Just explain what it is."', () => {
    expect(detectDeliverableRequest('Do not write a 90-day plan. Just explain what it is.')).toBeNull();
    expect(detectDeliverableRequest("Don't make a PDF, just tell me the deadline")).toBeNull();
  });
  it('"in a PDF from SAM" is a source, not the output (Codex pre-check 2026-12-06)', () => {
    expect(detectDeliverableRequest('Write a checklist based on the instructions in a PDF from SAM.')).toEqual({ wantsFile: false, format: null, dayPlan: null });
    expect(detectDeliverableRequest('Create a PDF from the checklist above')).toEqual({ wantsFile: true, format: 'PDF', dayPlan: null });
    expect(detectDeliverableRequest('Give me a checklist as a PDF from the notes above')).toEqual({ wantsFile: true, format: 'PDF', dayPlan: null });
  });
  it('an explicit download wish with no format is a file request; bare "download the solicitation documents" is not (Codex pre-check 2026-12-06)', () => {
    expect(detectDeliverableRequest('Give me a 90-day plan I can download')).toEqual({ wantsFile: true, format: null, dayPlan: 90 });
    expect(detectDeliverableRequest('Download the solicitation documents for W912PL')).toBeNull();
    expect(detectDeliverableRequest('Write a checklist for how to download the solicitation documents')).toEqual({ wantsFile: false, format: null, dayPlan: null });
    expect(detectDeliverableRequest('Make me a 30-day plan so I can print it.')?.wantsFile).toBe(true);
    expect(deliverableNote('Give me a 90-day plan I can download', '2030-11-17')).toMatch(/cannot create or attach files/);
  });
  it('PowerPoint is a format create_document cannot produce; PDF/Word/Excel are (Codex pre-check 2026-12-06)', () => {
    expect(isUnsupportedDocumentFormat(detectDeliverableRequest('Give me a SAM registration checklist as PowerPoint'))).toBe(true);
    expect(isUnsupportedDocumentFormat(detectDeliverableRequest('Give me a 90-day plan as a PDF'))).toBe(false);
    expect(isUnsupportedDocumentFormat(detectDeliverableRequest('Export this plan to Word'))).toBe(false);
    expect(isUnsupportedDocumentFormat(detectDeliverableRequest('Give me a 90-day plan I can download'))).toBe(false);
    expect(isUnsupportedDocumentFormat(null)).toBe(false);
  });
  it('no request → no note', () => {
    expect(deliverableNote('Which agencies buy HVAC in Texas?', '2030-11-17')).toBeNull();
  });
});

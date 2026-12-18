# P5b truth spot check (Claude, 2026-12-16)

The plan asked Claude to re-check 5 random documents of agy's visual truth against the page images.

- Pick: `random.seed('p5b-spotcheck'); random.sample(documents, 5)` over the fixture: doc-02, doc-03, doc-07, doc-15, doc-20.
- Each PDF was downloaded from its public SAM.gov attachment URL in the fixture; all 5 sha256 values match the fixture.
- Pages were rendered at 70 dpi and read by eye against `truth.json`.

| Doc | What it is | Truth fields checked | Result |
|---|---|---|---|
| doc-02 | Davis-Bacon wage determination CA20260001 | number, construction types, publication date | 3/3 match |
| doc-03 | SCA wage determination 2015-5233 Rev 35 | number, title, revision date, issuing agency, first occupation code 01011 | 5/5 match |
| doc-07 | Handwritten site-visit sign-in sheet | banner title, meeting date | 2/2 match |
| doc-15 | SF 18 RFQ N0042127Q1038 | request number, response date, issued-by office, CLIN 0001 | 4/4 match |
| doc-20 | SCA wage determination 1977-0727 Rev 81 | number, title, revision date, first occupation code 08010 | 4/4 match |

18/18 truth fields checked match the page. Finding (not a scoring error): 3 of these 5, and about 8 of the 20 fixture
documents, are wage determinations, sign-in sheets, maps or redacted J&As rather than the solicitation itself. The
result shows Granite-Docling reads the attachments pdf-parse can't, not that it reads solicitations in general.

Privacy: doc-07 is a handwritten sign-in sheet of private attendees. The public copy in this PR replaces their names
and phone numbers with placeholders (`[person-N]`, `[phone-X]`) in the model output, truth, documents, summary and
README. Scores are unchanged (computed before redaction).

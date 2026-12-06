# Gmail drafts (`gmail.compose`): Google verification readiness checklist

**For:** Eric. **Status:** checklist only. Nothing has been submitted to Google. Agent 4 queue item 4, 2026-11-28.

**Why:** "Save as Gmail draft" (`create_email_draft`, behind `CONNECTED_APPS` + `CONNECTED_APPS_DRAFTS_ALLOWLIST`) asks Google for `gmail.compose`. Google classes that scope as **restricted**. Until the app is verified:
- only listed test users can grant it;
- they see Google's unverified-app warning;
- their grant expires after 7 days.

Microsoft (`Mail.ReadWrite`) is a separate track and isn't covered here.

Sources (read 2026-11-28):
- Gmail scope table: https://developers.google.com/workspace/gmail/api/auth/scopes
- Restricted-scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Demo video and submission help: https://support.google.com/cloud/answer/13464321
- Testing status and audience: https://support.google.com/cloud/answer/15549945
- User Data Policy: https://developers.google.com/terms/api-services-user-data-policy
- CASA: https://www.appdefensealliance.org/standards/casa

---

## 1. Scopes we request today (from `src/lib/connected-apps/config.ts`)

| Capability | Google scopes | Google class | Review needed |
|---|---|---|---|
| identity (always) | `openid`, `email`, `profile` | non-sensitive | brand verification only |
| file (Drive picks) | `https://www.googleapis.com/auth/drive.file` | **non-sensitive** ("allows for a more streamlined verification process") | brand verification only |
| draft (save email draft) | `https://www.googleapis.com/auth/gmail.compose` | **restricted** ("Manage drafts and send emails") | brand + restricted-scope verification + security assessment |

Notes:
- Scopes are requested **incrementally**. The draft scope is asked only when a customer first saves a draft (`capabilities:['draft']` at `/start`), never at the first connect.
- `FORBIDDEN_SCOPES` (asserted by a test) blocks `mail.google.com`, `gmail.send`, `gmail.modify`, `gmail.readonly`, `drive` and `drive.readonly`.
- The Picker token is minted **without** mail scopes (`restrictedAccessTokenFor`), so `gmail.compose` never reaches the browser.

**Why not a narrower scope?** This is the justification Google asks for. Google has no draft-only scope:
- `gmail.compose` is the narrowest scope that allows `users.drafts.create`;
- `gmail.send` would let us send, which Mindy must never do, and it can't create drafts;
- `gmail.modify` and `gmail.readonly` are broader and are forbidden in code.

Mindy calls exactly one Gmail endpoint: `POST gmail/v1/users/me/drafts` (`src/lib/connected-apps/email-draft.ts`).

## 2. Before submitting: gaps found in the repo

- [ ] **The privacy policy has no Google user-data section.** `src/app/privacy` doesn't mention Google, Gmail, Drive or Limited Use. This is a blocker. Add a section that:
  - lists exactly what is accessed:
    - files the customer picks (`drive.file`);
    - their Google account name and email (identity);
    - saving a draft the customer asked for (`gmail.compose`);
  - states that Mindy never reads or sends mail;
  - says how tokens are stored: AES-256-GCM encrypted at rest, revoked and deleted on disconnect;
  - says how to disconnect and delete;
  - includes the Limited Use statement. The usual wording is "Mindy's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements." **Confirm the exact sentence against Google's current page before publishing.** The policy pages we read describe the requirement but don't print the sentence.
  - This is a public legal and copy change, so it needs Eric's approval.
- [ ] **Confirm what goes to the model.** The draft body is written by the model. Google's Limited Use rules restrict using Google user data for model training and cap human access. State in the policy that Google data isn't used to train models, and confirm our model provider's no-training terms cover it.
- [ ] **Homepage requirements.** getmindy.ai must:
  - describe the app;
  - not be only a login page;
  - link the **same** privacy policy URL that's on the consent screen.

## 3. Google Cloud console (Eric, in the project that owns the connected-apps OAuth client)

- [ ] **Branding:**
  - app name "Mindy" (no Google product names);
  - logo at 120×120 px, JPG/PNG/BMP, under 1 MB;
  - support email and developer contact.
- [ ] **Authorized domains:** getmindy.ai, verified in Google Search Console with a project Owner or Editor account.
- [ ] **App links:** homepage, privacy policy and terms (all on getmindy.ai).
- [ ] **Data Access:** list exactly the scopes in section 1 and nothing else. Every scope listed must be shown in the video.
- [ ] **Justification:** paste section 1's "Why not a narrower scope?" and pick the permitted Gmail application type. Read Google's Gmail product policy page to choose it; we haven't read it.
- [ ] **Brand verification first.** Google says it "typically takes 2-3 business days". After a pass, publish within 7 days.

## 4. Demo video (unlisted YouTube, English)

Google requires the video to show all of the following. Record it on production getmindy.ai with a test account; **never show a customer's data**.

- [ ] The **full OAuth flow**: Ask Mindy → Connect Google → the consent screen.
- [ ] The consent screen's **language set to English** (bottom-left).
- [ ] The **browser address bar with our OAuth client ID** on the consent screen.
- [ ] The consent screen listing **exactly** the scopes being submitted.
- [ ] The same app name and branding as the submission.
- [ ] **Each scope in use:**
  - `drive.file`: pick a file in the Google Picker and ask a question that cites it.
  - `gmail.compose`:
    - ask Mindy to write outreach;
    - Mindy shows the draft;
    - click **Save as Gmail draft**;
    - open Gmail → Drafts and show the draft there, **unsent**.
- [ ] Disconnect in Mindy, and show the grant gone in Google Account → Third-party connections. This isn't required, but it supports the Limited Use story.

## 5. Security assessment (CASA)

- Google: "If you store or transmit restricted scope data on servers, then you need to complete a security assessment."
  - Mindy's server stores the refresh token and calls Gmail itself.
  - So **expect a CASA assessment**: done by an authorized lab and renewed "at least every 12 months" after the Letter of Assessment.
- The tier, the cost and who pays aren't stated on the pages we read. Get quotes from an authorized lab: https://www.appdefensealliance.org/certification/authorized-labs.
  - **This is a cost decision for Eric.**
- Restricted-scope verification "can potentially take several weeks", and the lab's time adds to that.

## 6. Until verification: what customers experience

- At most **100 test users** while the app is in Testing.
- They see Google's **unverified-app warning** before consenting.
- **Their authorization expires after 7 days**, including the refresh token. Only `openid` / `email` / `profile` don't expire.
  - After 7 days, a test user's next draft gets `reauth_needed`, and Mindy offers Reconnect (the #2555 rule). Expect this; it isn't a bug.
- A customer who isn't a listed test user can be blocked on Google's own page, and they **never come back to Mindy**. #2632 logs a `start` line with no matching `callback` for exactly this case.
- `drive.file` alone (file picks) needs **only brand verification**. Files can go public before drafts do.
  - Consider shipping files first: drafts stay on the allowlist until the restricted review and CASA finish.

## 7. Decisions for Eric

1. Approve the privacy-policy Google section (copy + legal).
2. Pursue `gmail.compose` verification now (CASA cost + weeks), or launch Drive files publicly first and keep drafts to test users.
3. Who records the demo video, and from which test account.

# 04 Return and resubmit, and approval with a reason

## Goal

Close the loop between staff and manager. A returned claim can be fixed and sent again,
linked to the original. A manager who approves a claim that still breaks the policy must
say why, and that reason is kept with the decision.

## Scope

- In: `replaces_id` on claims, a name filter on the claim list, the approval rule,
  "Your claims" and resubmission on the staff page, resubmission and reason prompts on
  the review page.
- Out: accounts and passwords (the name typed on the staff page identifies the person),
  editing a claim in place, overriding a single flag.

## Contracts

- `POST /api/claims/check` takes an optional `replaces_id`. Checked before any model call:
  unknown claim 404; claim not returned 409; claim sent by someone else 422 (names match
  ignoring case and outer spaces); claim already resubmitted 409.
- `POST /api/claims/{id}/submit` repeats the "already resubmitted" check, so two drafts
  cannot both replace one claim.
- `GET /api/claims?submitted_by=` filters by name; it combines with `status`.
- Each claim now carries `replaces_id`, `replaced_by_id` (the sent claim that replaced it),
  and `decision_comment` (the latest decision's comment). The detail view also carries
  `raw_text` and `replaces` (`id`, `returned_comment`, `returned_at`).
- `POST /api/claims/{id}/decision` with `approve` on a claim with violations needs a
  non-empty `comment`, else 422. Claims with only review items, or none, need no reason.
- Existing databases gain the `replaces_id` column on startup.

## Acceptance criteria

- **Resubmit:** Given claim 1 was returned to Sara with "Attach the receipt", when Sara
  clicks "Fix and resubmit", then the form fills with her original text and a banner shows
  the comment; the checked claim says "Resubmission of claim 1"; once sent, claim 1 shows
  "Resubmitted as claim 2" and the manager's queue tags claim 2 "Resubmitted".
- **Only once, only by the sender:** Given claim 1 was already resubmitted, then another
  resubmission is refused (409). Given Fahad tries to resubmit Sara's claim, then 422.
- **No wasted model call:** Given a refused resubmission, then the model is not called.
- **Reason required:** Given a submitted claim with 4 violations, when the manager approves
  with an empty comment, then nothing is saved, the comment box shakes and says a reason is
  needed. With a reason, the claim is approved and Sara sees "Approved with a reason".
- **Boundary:** Given a claim with 0 violations and 1 review item, then it can be approved
  without a reason.

## Verification

- 17 new tests in `tests/test_resubmit.py`; 83 tests pass in total.
- Browser walk-through with a stand-in model: approve without reason refused; return;
  fix and resubmit; review shows the link; approve with reason; staff list updates.

## Change log

- 2026-11-30: First version.

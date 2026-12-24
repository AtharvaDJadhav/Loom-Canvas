import assert from "node:assert/strict";
import test from "node:test";
import { validateShareCreation } from "../lib/shareValidation.js";

test("defaults share links to public read-only for existing clients", () => {
  assert.deepEqual(validateShareCreation(), {
    accessType: "public",
    role: "viewer",
    emails: [],
  });
  assert.deepEqual(validateShareCreation({}), {
    accessType: "public",
    role: "viewer",
    emails: [],
  });
});

test("normalizes and deduplicates invited email addresses for private links", () => {
  assert.deepEqual(
    validateShareCreation({
      accessType: "private",
      emails: [" Person@example.com ", "person@example.com", "team@example.org"],
    }),
    {
      accessType: "private",
      role: "viewer",
      emails: ["person@example.com", "team@example.org"],
    },
  );
});

test("rejects private links without valid invitees and public links with invitees", () => {
  assert.throws(
    () => validateShareCreation({ accessType: "private", emails: [] }),
    /at least one invited email/,
  );
  assert.throws(
    () =>
      validateShareCreation({
        accessType: "private",
        emails: ["not-an-email"],
      }),
    /Invalid invited email address/,
  );
  assert.throws(
    () => validateShareCreation({ accessType: "public", emails: ["a@b.com"] }),
    /cannot include invite-only/,
  );
});

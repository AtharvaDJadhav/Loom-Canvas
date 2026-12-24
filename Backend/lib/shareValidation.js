const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateShareCreation(input) {
  if (input === undefined) input = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Share settings are invalid.");
  }

  const accessType = input.accessType ?? "public";
  if (accessType !== "public" && accessType !== "private") {
    throw new Error("Share type must be public or private.");
  }

  const role = input.role ?? "viewer";
  if (role !== "viewer" && role !== "editor") {
    throw new Error("Share role must be viewer or editor.");
  }

  if (accessType === "public") {
    if (
      input.emails !== undefined &&
      (!Array.isArray(input.emails) || input.emails.length > 0)
    ) {
      throw new Error("Public links cannot include invite-only email addresses.");
    }
    return { accessType, role, emails: [] };
  }

  if (!Array.isArray(input.emails) || input.emails.length === 0) {
    throw new Error("Private links require at least one invited email address.");
  }
  if (input.emails.length > 100) {
    throw new Error("A private link can invite up to 100 email addresses.");
  }

  const emails = [];
  const seen = new Set();
  for (const value of input.emails) {
    if (typeof value !== "string") {
      throw new Error("Invited email addresses must be text.");
    }
    const email = value.trim().toLowerCase();
    if (email.length > 190 || !EMAIL_PATTERN.test(email)) {
      throw new Error(`Invalid invited email address: ${value}`);
    }
    if (!seen.has(email)) {
      seen.add(email);
      emails.push(email);
    }
  }

  if (!emails.length) {
    throw new Error("Private links require at least one invited email address.");
  }
  return { accessType, role, emails };
}

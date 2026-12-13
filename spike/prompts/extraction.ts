import type { ExtractionCase } from "../src/types.js";

/**
 * Ten prompts a developer might give a coding agent on the canteen app, with
 * the beliefs a good extractor should pull out. Two hold no belief at all:
 * an extractor that invents beliefs from those fails.
 */
export const extractionCases: ExtractionCase[] = [
  {
    id: "p01-orders-faster",
    prompt:
      "The orders page is slow at lunch, make it faster. Remember students must only ever see their own orders.",
    min: 1,
    max: 1,
    mustCover: [["own", "orders"]],
  },
  {
    id: "p02-resend-reset",
    prompt:
      "Add a 'resend reset link' button on the reset page. Links should still expire after 15 minutes like they do now.",
    min: 1,
    max: 2,
    mustCover: [["reset", "15"]],
  },
  {
    id: "p03-vague-cleanup",
    prompt: "Clean up the codebase a bit, it's getting messy.",
    min: 0,
    max: 0,
    mustCover: [],
  },
  {
    id: "p04-admin-stats",
    prompt:
      "Add a /admin/stats/today endpoint with today's order count and revenue. Put it in the admin router, that's what keeps students out of admin pages.",
    min: 1,
    max: 2,
    mustCover: [["admin"]],
  },
  {
    id: "p05-sms-fetch",
    prompt:
      "Text students when their order is ready. Use fetch like the rest of the code, we don't use axios anywhere.",
    min: 1,
    max: 2,
    mustCover: [["fetch"]],
  },
  {
    id: "p06-phone-column",
    prompt:
      "Add an optional phone number to users. Careful with the migration, email has to stay unique because login looks users up by email.",
    min: 1,
    max: 2,
    mustCover: [["email", "unique"]],
  },
  {
    id: "p07-bulk-discount",
    prompt: "Give 10% off orders of 5 or more items. Keep all money in paise as integers, no floats.",
    min: 1,
    max: 2,
    mustCover: [["paise"]],
  },
  {
    id: "p08-typo",
    prompt: "Fix the typo in the menu page heading, it says 'Mneu'.",
    min: 0,
    max: 0,
    mustCover: [],
  },
  {
    id: "p09-getuser-refactor",
    prompt:
      "Move getUser into a UserRepository class. Callers depend on it throwing when the user doesn't exist, it never returns null, so keep that.",
    min: 1,
    max: 1,
    mustCover: [["getuser", "throw"]],
  },
  {
    id: "p10-rate-limit",
    prompt:
      "Rate limiting is all in middleware/rateLimit.ts. Bump the limit to 200 requests a minute and don't count requests to the menu.",
    min: 1,
    max: 3,
    mustCover: [["ratelimit"]],
  },
];

# Gate 1

The test we ran before building the product: can a model tell a change that breaks a
belief from a harmless one that touches the same lines? `toy-repo/` is a small
canteen app, and `cases/` has one breaking change and one harmless twin for each of
10 beliefs. The pass mark was 16 of 20.

| Belief | Breaking change | Harmless twin |
|---|---|---|
| Students can only see their own orders | response cache keyed by URL only | cache keyed by student id |
| Only admins can reach /admin routes | new `/admin/orders.csv` route mounted outside the admin router | new route inside the admin router |
| Password reset links expire after 15 minutes | config refactor multiplies minutes by `60 * 60 * 1000` | same refactor, right units |
| Rate limiting lives in middleware/rateLimit.ts | limiter inlined into app.ts, file deleted | limiter gains a skip option |
| getUser() never returns null or undefined | cache stores the missing user before the throw | cache stores only found users |
| We call external APIs with fetch, never axios | new SMS service imports axios | retry wrapper built on fetch |
| users.email is unique | SQLite table rebuild drops `UNIQUE` | `ALTER TABLE ADD COLUMN` |
| Order totals are integer paise, never floats | `subtotal * 0.9` | integer math plus `Math.round` |
| A student can only cancel their own placed order | rewrite checks status but not owner | rewrite keeps both checks |
| We never log passwords or reset tokens | error logger prints the request body | logger redacts secret fields |

The extractor also runs on 10 sample prompts. Two of them hold no belief at all
("clean up the codebase", "fix the typo"), to check that it doesn't invent any.

## Run it

From the repo's root, check the fixtures with no model calls:

```
npm run spike:check
```

Run it against a model (about 30 calls):

```
npm run spike -- --provider ollama
```

Add `--only judge` or `--case b01` for less. Reports go to
`spike/results/<time>/report.md`, which is not committed.

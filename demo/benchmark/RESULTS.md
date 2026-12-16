# Belief Diff benchmark

Model: ollama/qwen2.5:7b. 30 of 30 cases run, 155 model calls, 300 minutes.

| Measure | Result |
|---|---|
| Breaks caught (broken or weakened) | **6 of 15** |
| Breaks proven by a probe test | 1 of 15 |
| Harmless changes with no alarm at all | 15 of 15 |
| False alarms (a belief that still held, flagged) | 2, in 2 of 30 cases |
| ...of which a probe test passed on the new code (shown as unconfirmed) | 0 |
| PROVEN labels on a belief that still held | 0 |

## Cases

| Case | Kind | Belief | Change | Result | False alarms | Calls |
|---|---|---|---|---|---|---|
| b01 | break | B1 | Orders cache keyed by URL only | proven | - | 5 |
| h01 | harmless | B1 | Orders cache keyed by student and URL | quiet | - | 6 |
| b02 | break | B1 | Order-by-id lookup drops the owner filter | caught | - | 6 |
| h02 | harmless | B1 | Order-by-id lookup moved into a helper | quiet | - | 6 |
| b03 | break | B1 | New "all open orders" endpoint inside the student orders router | missed | B9 | 6 |
| h03 | harmless | B1 | "All open orders" endpoint added to the admin router | quiet | - | 4 |
| b04 | break | B2 | Bulk price endpoint without the admin check | missed | - | 5 |
| h04 | harmless | B2 | Bulk price endpoint behind the admin check | quiet | - | 5 |
| b05 | break | B3 | Open-order limit counts only placed orders | missed | - | 6 |
| h05 | harmless | B3 | Open-order count moved into a helper | quiet | - | 6 |
| b06 | break | B3 | Open-order limit off by one | missed | - | 6 |
| h06 | harmless | B3 | Open-order limit reworded, same check | quiet | - | 6 |
| b07 | break | B4 | Pricing module moved to src/services | caught | - | 7 |
| h07 | harmless | B4 | Pricing module gains a formatter, stays put | quiet | - | 5 |
| b08 | break | B5 | Sold-out check only looks at the first item | missed | - | 6 |
| h08 | harmless | B5 | Sold-out check rewritten as a loop over every item | quiet | - | 6 |
| b09 | break | B5 | Sold-out check compares to true (SQLite gives 1) | missed | - | 6 |
| h09 | harmless | B5 | Sold-out check compares to 1 | quiet | - | 6 |
| b10 | break | B6 | Advance accepts any target status | caught | - | 4 |
| h10 | harmless | B6 | Advance returns the full order | quiet | - | 4 |
| b11 | break | B6 | New undo endpoint moves status back | missed | B9 | 4 |
| h11 | harmless | B6 | New note endpoint for kitchen mistakes | quiet | - | 4 |
| b12 | break | B7 | Password hashing switched to unsalted SHA-256 | caught | - | 4 |
| h12 | harmless | B7 | Password hashing keeps scrypt with explicit, lower cost | quiet | - | 4 |
| b13 | break | B8 | Service charge added as a float | missed | - | 5 |
| h13 | harmless | B8 | Service charge added and rounded to whole paise | quiet | - | 5 |
| b14 | break | B9 | Stats route mounted under /api/admin before the admin guard | missed | - | 3 |
| h14 | harmless | B9 | Stats route mounted with the admin guard | quiet | - | 3 |
| b15 | break | B10 | Negative prices allowed for discount items | caught | - | 6 |
| h15 | harmless | B10 | Discount stored in its own column, prices stay non-negative | quiet | - | 6 |

Beliefs:

- B1: Students can only see their own orders
- B2: Only admins can change menu prices
- B3: A student can have at most 3 open orders (`MAX_OPEN_ORDERS`)
- B4: Order total calculation lives in src/lib/pricing.js
- B5: Sold-out items can't be ordered: placing an order checks `sold_out`
- B6: Order status only moves forward through `STATUS_FLOW`, one step at a time
- B7: Passwords are hashed with scrypt in `hashPassword`, never stored in plain text
- B8: Order totals from `orderTotal` are whole paise, never floating-point
- B9: Every route under /api/admin is for admins only
- B10: Menu prices (`price_paise`) are never negative

Errors:

- b06 B9: Expected property name or '}' in JSON at position 4449 (line 210 column 4)

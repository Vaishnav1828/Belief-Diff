# Campus canteen

A small canteen ordering app: students log in, order from the menu and see their orders; the kitchen admin moves orders along and edits the menu. It's the demo target for Belief Diff.

- Express 5 and Node's built-in SQLite (`node:sqlite`), so there's nothing native to install.
- Money is integer paise (₹1 = 100 paise).
- Demo logins: `asha@campus.edu`, `ben@campus.edu` (students) and `admin@campus.edu`. The password is `canteen123` for all three.

```
npm install
npm test
npm start
```

Then open http://localhost:3000.

import { createApp } from "./app.js";
import { openDb } from "./db.js";

const port = Number(process.env.PORT ?? 3000);
createApp({ db: openDb(process.env.CANTEEN_DB ?? "canteen.db") }).listen(port, () => {
  console.log(`Campus canteen on http://localhost:${port} (log in as asha@campus.edu / canteen123)`);
});

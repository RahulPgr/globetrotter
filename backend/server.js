import { app } from "./app.js";
import { getDb } from "./db.js";

const PORT = Number(process.env.PORT || 3001);
getDb();
app.listen(PORT, () => {
  console.log(`GlobeTrotter backend running on http://localhost:${PORT}`);
});

import { app } from "../backend/app.js";
export default function handler(req, res) {
  try {
    const url = new URL(req.url, "http://localhost");
    const path = url.searchParams.get("__path");
    if (path !== null) {
      url.searchParams.delete("__path");
      const qs = url.searchParams.toString();
      req.url = `/api/${path}${qs ? `?${qs}` : ""}`;
    }
  } catch {
    // Keep original URL.
  }
  return app(req, res);
}

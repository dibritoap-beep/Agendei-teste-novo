import { app } from "../backend";

export default function handler(req: any, res: any) {
  try {
    const parsedUrl = new URL(req.url || "/", "http://localhost");
    const subPath = parsedUrl.searchParams.get("__path");
    if (subPath) {
      parsedUrl.searchParams.delete("__path");
      const cleanSub = subPath.replace(/^\/+/, "");
      const qs = parsedUrl.searchParams.toString();
      req.url = `/api/${cleanSub}${qs ? `?${qs}` : ""}`;
    }
  } catch {
    // keep original req.url on parse fallback
  }
  return app(req, res);
}

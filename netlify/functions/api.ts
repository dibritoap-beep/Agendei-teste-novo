import serverless from "serverless-http";
import { app } from "../../backend";

const baseHandler = serverless(app);

export const handler = async (event: any, context: any) => {
  if (event && typeof event.path === "string" && event.path.startsWith("/.netlify/functions/api")) {
    const stripped = event.path.replace(/^\/\.netlify\/functions\/api/, "") || "/";
    event.path = stripped.startsWith("/api/") ? stripped : `/api${stripped.startsWith("/") ? stripped : `/${stripped}`}`;
  }
  return baseHandler(event, context);
};

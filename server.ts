import { app } from "./backend";
import express from "express";
import path from "path";

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;

  // Garantir MIME type correto para Service Workers (dev-sw.js, sw.js, sw-push.js)
  app.use((req, res, next) => {
    if (
      req.path === '/dev-sw.js' ||
      req.path === '/sw.js' ||
      req.path === '/sw-push.js' ||
      /^\/workbox-[\w.-]+\.js$/.test(req.path)
    ) {
      const origSetHeader = res.setHeader.bind(res);
      origSetHeader('Content-Type', 'application/javascript; charset=utf-8');
      origSetHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      origSetHeader('Service-Worker-Allowed', '/');
      res.setHeader = ((name: string, value: number | string | readonly string[]) => {
        if (typeof name === 'string' && name.toLowerCase() === 'content-type') {
          return origSetHeader(name, 'application/javascript; charset=utf-8');
        }
        return origSetHeader(name, value);
      }) as typeof res.setHeader;
    }
    next();
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        return next();
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

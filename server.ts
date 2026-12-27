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

  // Garantir que HTML nunca fique preso em cache antigo após atualizações
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && (req.path === '/' || req.path.endsWith('.html'))) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed?.code) {
          return next();
        }
        const code = transformed.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in preview runtime */'
          )
          .replace(
            'throw new Error("send was called before connect");',
            'return;'
          )
          .replace(
            'wsTransport.send(data);',
            '/* HMR WebSocket send disabled */'
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        return res.send(code);
      } catch {
        return next();
      }
    });
    app.get(['/manifest.webmanifest', '/manifest.json'], (_req, res, next) => {
      try {
        const manifestPath = path.join(process.cwd(), 'public', 'manifest.json');
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        return res.sendFile(manifestPath);
      } catch {
        return next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        return next();
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

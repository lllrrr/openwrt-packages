import { CSS_TARGETS } from './scripts/css-targets.mjs';
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { buildLuciJs } from './scripts/luci-js.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OPENWRT_URL = (process.env.OPENWRT_URL || 'http://192.168.1.1').replace(/\/$/, '');

const LUCI_JS_ROUTES = {
  '/luci-static/resources/menu-lxinwrt.js': ['src/menu-lxinwrt.js', 'menu-lxinwrt.js'],
  '/luci-static/resources/view/lxinwrt/dashboard.js': ['src/view/lxinwrt/dashboard.js', 'dashboard.js'],
};

const CSS_ROUTES = {
  '/luci-static/lxinwrt/base.css': '/src/styles/base.css',
  '/luci-static/lxinwrt/admin.css': '/src/styles/admin.css',
  '/luci-static/lxinwrt/cascade.css': '/src/styles/cascade.css',
};

function openwrtLuciProxy(targetUrl) {
  const target = new URL(targetUrl);
  const client = target.protocol === 'https:' ? https : http;

  return {
    name: 'openwrt-luci-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const urlPath = (req.url || '/').split('?')[0];

        if (
          urlPath.startsWith('/@') ||
          urlPath.startsWith('/src/') ||
          urlPath.startsWith('/node_modules/')
        ) {
          return next();
        }

        if (CSS_ROUTES[urlPath]) {
          req.url = CSS_ROUTES[urlPath];
          return next();
        }

        if (urlPath === '/luci-static/lxinwrt/logo.svg') {
          const svgPath = path.join(__dirname, 'src/assets/logo.svg');
          if (fs.existsSync(svgPath)) {
            res.setHeader('Content-Type', 'image/svg+xml');
            res.end(fs.readFileSync(svgPath));
            return;
          }
        }

        if (LUCI_JS_ROUTES[urlPath]) {
          try {
            const [srcRel, outName] = LUCI_JS_ROUTES[urlPath];
            const code = await buildLuciJs(srcRel, outName, { minify: false });
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(code);
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end(`Failed to build ${urlPath}: ${err.message}\n`);
          }
          return;
        }

        const headers = { ...req.headers, host: target.host };
        delete headers['accept-encoding'];
        delete headers.origin;
        delete headers.referer;

        const proxyReq = client.request(
          {
            hostname: target.hostname,
            port: target.port || (target.protocol === 'https:' ? 443 : 80),
            path: req.url,
            method: req.method,
            headers,
            rejectUnauthorized: false,
          },
          (proxyRes) => {
            const respHeaders = { ...proxyRes.headers };
            if (respHeaders.location && respHeaders.location.startsWith(targetUrl)) {
              respHeaders.location = respHeaders.location.slice(targetUrl.length) || '/';
            }
            if (Array.isArray(respHeaders['set-cookie'])) {
              respHeaders['set-cookie'] = respHeaders['set-cookie'].map((c) =>
                c.replace(/;\s*Domain=[^;]+/gi, '').replace(/;\s*Secure/gi, '')
              );
            }

            const contentType = String(respHeaders['content-type'] || '');
            if (contentType.includes('text/html')) {
              const chunks = [];
              proxyRes.on('data', (chunk) => chunks.push(chunk));
              proxyRes.on('end', () => {
                let html = Buffer.concat(chunks).toString('utf8');
                html = html.replace(/<link\b[^>]*\bhref="(\/luci-static\/lxinwrt\/(?:base|admin|cascade)\.css)(?:\?[^"]*)?"[^>]*>/gi,
                  (link, route) => '<script type="module">import "' + CSS_ROUTES[route] + '";</script>');
                html = html.replace('</head>', '<script type="module" src="/@vite/client"></script></head>');
                delete respHeaders['content-length'];
                res.writeHead(proxyRes.statusCode || 200, respHeaders);
                res.end(html);
              });
            } else {
              res.writeHead(proxyRes.statusCode || 200, respHeaders);
              proxyRes.pipe(res);
            }
          }
        );

        proxyReq.on('error', (err) => {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(`Failed to proxy to OpenWrt router at ${targetUrl}: ${err.message}\n`);
        });

        req.pipe(proxyReq);
      });
    },
  };
}

export default defineConfig({
  plugins: [openwrtLuciProxy(OPENWRT_URL)],
  css: {
    transformer: 'lightningcss',
    lightningcss: {
      targets: CSS_TARGETS,
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
});

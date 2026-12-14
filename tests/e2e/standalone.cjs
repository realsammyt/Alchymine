// Mirror the COPY steps of the release image, with the built web app on
// loopback. Next sets its own working directory in standalone/server.js.
const { cpSync, existsSync } = require("node:fs");
const { resolve } = require("node:path");

const root = resolve(process.env.E2E_WEB_ROOT || "../../alchymine/web");
const next = resolve(root, ".next");
const server = resolve(next, "standalone/server.js");
if (!existsSync(server)) throw new Error("Run npm run build in alchymine/web first.");

cpSync(resolve(root, "public"), resolve(next, "standalone/public"), { recursive: true });
cpSync(resolve(next, "static"), resolve(next, "standalone/.next/static"), { recursive: true });
process.env.HOSTNAME = "127.0.0.1";
require(server);

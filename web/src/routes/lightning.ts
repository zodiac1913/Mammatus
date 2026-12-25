import { Hono } from "hono";

export const lightningRoutes = new Hono();

for (const filename of [
  "lightning.apk",
  "lightning-windows.zip",
  "lightning-linux.tar.gz",
  "lightning-linux-install.sh",
]) {
  lightningRoutes.get(`/${filename}`, (c) => c.text("Lightning downloads are coming soon.", 503));
}

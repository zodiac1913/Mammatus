import { expect, test } from "bun:test";
import { lightningRoutes } from "./lightning";

test.each([
  "lightning.apk",
  "lightning-windows.zip",
  "lightning-linux.tar.gz",
  "lightning-linux-install.sh",
])("%s reports that Lightning is coming soon", async (filename) => {
  const response = await lightningRoutes.request(`/${filename}`);

  expect(response.status).toBe(503);
  expect(await response.text()).toBe("Lightning downloads are coming soon.");
});

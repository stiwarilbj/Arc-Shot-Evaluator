// Cuts every labelled person out of the photographs with the app's own code
// node --experimental-strip-types crops.mjs people.json raw/ crops.bin
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOOK_CHANNELS, playerLooks } from "../../frontend/src/features/freezeFloor/playerLook.ts";

const [list, folder, out] = process.argv.slice(2);
const pictures = JSON.parse(readFileSync(list, "utf8")), sizes = JSON.parse(readFileSync(join(folder, "sizes.json"), "utf8"));
const parts = [];
for (const [name, people] of Object.entries(pictures)) {
  const [width, height] = sizes[name];
  const pixels = { data: new Uint8Array(readFileSync(join(folder, `${name}.rgb`))), width, height, channels: 3 };
  await playerLooks(pixels, people.map((p) => p.slice(1)), async (input) => {
    parts.push(Uint8Array.from(input.data, (v) => Math.round(v * 255)));
    return new Float32Array(input.count * LOOK_CHANNELS);
  });
}
writeFileSync(out, Buffer.concat(parts));

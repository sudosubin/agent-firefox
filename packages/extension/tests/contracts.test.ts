import {test} from "vite-plus/test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {generateTypes} from "@extension-scripts/contracts";
import {root, tempDir} from "@extension-tests/cli";

// The Rust side of the contract (af-contracts) is tested in packages/cli/tests/contracts.rs.
test("type generation is deterministic, detects stale/obsolete outputs without editing them, and repairs only its output tree", async (t) => {
  const directory = tempDir(t);
  await fs.cp(path.join(root, "contracts"), path.join(directory, "contracts"), {recursive: true});
  await generateTypes(false, directory);
  await generateTypes(true, directory);
  const generated = path.join(directory, "packages/extension/src/protocol/generated");
  for (const name of ["wire.d.ts", "constants.ts"])
    assert.equal(
      await fs.readFile(path.join(generated, name), "utf8"),
      await fs.readFile(path.join(root, "packages/extension/src/protocol/generated", name), "utf8"),
      `${name} differs from the committed file`,
    );
  const types = path.join(generated, "wire.d.ts");
  const original = await fs.readFile(types, "utf8"),
    stale = original + "// stale\n";
  await fs.writeFile(types, stale);
  await assert.rejects(generateTypes(true, directory), /Stale generated types/);
  assert.equal(await fs.readFile(types, "utf8"), stale);
  await generateTypes(false, directory);
  assert.equal(await fs.readFile(types, "utf8"), original);
  // An obsolete generated file fails the check untouched; writing removes it.
  const obsolete = path.join(generated, "obsolete.ts");
  await fs.writeFile(obsolete, "");
  await assert.rejects(generateTypes(true, directory), /obsolete\.ts/);
  await fs.access(obsolete);
  await generateTypes(false, directory);
  await assert.rejects(fs.access(obsolete));
}, 60000);

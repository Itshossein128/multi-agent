const { spawnSync } = require("node:child_process");
const path = require("node:path");

const result = spawnSync(
  process.execPath,
  [path.join(__dirname, "node_modules", "eslint", "bin", "eslint.js"), ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_PATH: path.join(__dirname, "node_modules"),
    },
  },
);

process.exit(result.status ?? 1);

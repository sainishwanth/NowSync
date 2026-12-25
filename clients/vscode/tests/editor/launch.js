const { existsSync, readdirSync } = require('node:fs');
const { dirname, join } = require('node:path');

// Newer Windows archives keep the application in a folder named after the commit.
function resources(folder) {
  const versioned = existsSync(folder) && readdirSync(folder).find(name => /^[0-9a-f]{10}$/.test(name) && existsSync(join(folder, name, 'resources', 'app')));
  return versioned ? join(folder, versioned, 'resources') : join(folder, 'resources');
}

// Use the CLI entry point directly so Windows never parses test paths as cmd.exe syntax.
exports.installCommand = (program, folders, vsix, platform = process.platform) => {
  const folder = dirname(program);
  const cli = join(platform === 'darwin' ? join(folder, '../Resources') : resources(folder), 'app', 'out', 'cli.js');
  return { program, args: [cli, ...folders, '--install-extension', vsix], env: { ELECTRON_RUN_AS_NODE: '1' } };
};

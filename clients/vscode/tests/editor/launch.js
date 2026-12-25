const { dirname, join } = require('node:path');

// Use the CLI entry point directly so Windows never parses test paths as cmd.exe syntax.
exports.installCommand = (program, folders, vsix, platform = process.platform) => {
  const resources = platform === 'darwin' ? '../Resources' : 'resources';
  const cli = join(dirname(program), resources, 'app', 'out', 'cli.js');
  return { program, args: [cli, ...folders, '--install-extension', vsix], env: { ELECTRON_RUN_AS_NODE: '1' } };
};

import {execFileSync} from 'node:child_process';
import {cpSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
rmSync('dist',{force:true,recursive:true});
execFileSync(process.execPath,['node_modules/typescript/bin/tsc','-p','tsconfig.json'],{stdio:'inherit'});
// The contract types live outside this folder, so tsc repeats the path from the repository root.
cpSync('dist/.build/clients/browser/src','dist',{recursive:true});
rmSync('dist/.build',{recursive:true});
cpSync('public','dist',{recursive:true});
// Scripts that run in the page cannot import or load a file, so each gets its own copy of the design tokens.
const tokens = JSON.stringify(readFileSync('public/tokens.css','utf8'));
for (const file of ['form-fields.js','command-palette.js']) {
  const parts = readFileSync('dist/'+file,'utf8').split("'@tokens'");
  if (parts.length !== 2) throw new Error(`${file} must name the design tokens once`);
  writeFileSync('dist/'+file,parts.join(tokens));
}

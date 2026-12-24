import {execFileSync} from 'node:child_process';
import {cpSync,rmSync} from 'node:fs';
rmSync('dist',{force:true,recursive:true});
execFileSync(process.execPath,['node_modules/typescript/bin/tsc','-p','tsconfig.json'],{stdio:'inherit'});
// The contract types live outside this folder, so tsc repeats the path from the repository root.
cpSync('dist/.build/clients/browser/src','dist',{recursive:true});
rmSync('dist/.build',{recursive:true});
cpSync('public','dist',{recursive:true});

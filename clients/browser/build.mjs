import {execFileSync} from 'node:child_process';
import {cpSync,rmSync} from 'node:fs';
rmSync('dist',{force:true,recursive:true});
execFileSync(process.execPath,['node_modules/typescript/bin/tsc','-p','tsconfig.json'],{stdio:'inherit'});
cpSync('public','dist',{recursive:true});

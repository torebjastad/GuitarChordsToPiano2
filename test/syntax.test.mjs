// Every app script must at least parse (catches a broken file before it is pushed).
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const files = ['sw.js', 'server.js', 'api/ug.js', 'lib/ug-fetch.js', ...readdirSync('js').filter((f) => f.endsWith('.js')).map((f) => 'js/' + f)];
for (const f of files) execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
console.log(`syntax ok: ${files.length} files`);

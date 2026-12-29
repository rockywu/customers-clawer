import { createHash, createPublicKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProgram } from './build-program.mjs';

const version = Number(process.argv[2]);
if (!Number.isSafeInteger(version) || version < 2) throw Error('Specify a new positive release number >= 2');
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const folder = '../releases/' + version;
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const login = json(folder + '/account-login.json');
if (login.version !== version) throw Error('Account login version must match the release directory');
const privateKey = readFileSync(join(homedir(), '.config/codex/secrets/customers-clawer-publisher.pem'));
const key = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
if (key !== readFileSync('../../internal/control/publisher.pub','utf8')) throw Error('Wrong publishing key');
const index = [];
mkdirSync(folder + '/programs', {recursive:true});
const writeOnce = (path, data) => {
  if (!existsSync(path)) writeFileSync(path, data, {flag:'wx'});
  else if (readFileSync(path, 'utf8') !== data) throw Error('Immutable release, use a new version: ' + path);
};
for (const platform of ['douyin','kuaishou', ...(login.platforms.xhs ? ['xhs'] : [])]) {
  const operations = platform === 'xhs' ? ['add','verify','peer'] : ['add','verify','keyword','peer','live'];
  for (const operation of operations) {
    const entry = platform + '.' + operation;
    const { code, modules } = await buildProgram(platform, operation, version, json, folder, login);
    const sha256 = createHash('sha256').update(code).digest('hex');
    const signature = sign(null, Buffer.from(['clawer-program-v1',version,entry,sha256].join('\n')), privateKey).toString('base64');
    const bytes = Buffer.byteLength(code);
    if (bytes > 512*1024) throw Error('Program too large');
    writeOnce(folder+'/programs/'+entry+'.js', code);
    index.push({version,entry,sha256,signature,bytes,modules});
    console.log(entry,bytes,modules.length);
  }
}
writeOnce(folder+'/programs/index.json',JSON.stringify(index,null,2)+'\n');

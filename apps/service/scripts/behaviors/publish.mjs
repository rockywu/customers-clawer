import { build } from 'esbuild';
import { createHash, createPublicKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const allowed = new Set(['node:timers/promises', 'node:crypto', 'node:dns/promises', 'node:https']);
mkdirSync(folder + '/programs', {recursive:true});
const writeOnce = (path, data) => {
  if (!existsSync(path)) writeFileSync(path, data, {flag:'wx'});
  else if (readFileSync(path, 'utf8') !== data) throw Error('Immutable release, use a new version: ' + path);
};
for (const platform of ['douyin','kuaishou']) {
  for (const operation of ['add','verify','keyword','peer','live']) {
    const entry = platform + '.' + operation;
    let contents;
    if (operation === 'add' || operation === 'verify') {
      const [open,verify] = login.platforms[platform].steps;
      contents = `import {account} from './runner/account.ts';
export default async function ${platform}_${operation}(host) {
  return account(host, ${verify.timeoutMs}, ${open.timeoutMs});
}`;
    } else {
      const rules = {flow: json(folder+'/flows/'+operation+'.json'), selectors:json(folder+'/platforms/'+platform+'.json')[operation]};
      const chain = platform + operation[0].toUpperCase() + operation.slice(1);
      contents = `import {collect} from './runner/collection.ts';
import {${chain}} from './plugins/${platform}-crawler/src/${platform}.ts';
export default async function ${platform}_${operation}(host) {
  return collect(host,${chain},${JSON.stringify({op:'start',scriptVersion:version,scripts:rules})});
}`;
    }
    const result = await build({
      // v2 is already signed. Include the release number in future bundles so
      // unchanged code in two releases can be retrieved by digest with its own signature.
      banner: version > 2 ? {js: '// Customers Clawer v' + version + ' ' + entry} : undefined,
      stdin: {contents, loader:'ts', resolveDir:process.cwd(), sourcefile:entry+'.ts'},
      bundle:true, platform:'node', target:'node22', format:'esm', write:false, metafile:true,
      alias:{'douyin-crawler':'./plugins/douyin-crawler/src/index.ts','playwright-tools/runtime':'./plugins/playwright-tools/src/runtime.ts'},
    });
    const code = result.outputFiles[0].text;
    const output = Object.values(result.metafile.outputs)[0];
    if (output.imports.some(i=>!allowed.has(i.path) || i.kind!=='import-statement') ||
        /\b(?:eval|require|import)\s*\(|\bprocess\./.test(code)) throw Error('Unsupported dependencies in '+entry);
    const modules = Object.keys(output.inputs).filter(p=>output.inputs[p].bytesInOutput>0);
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

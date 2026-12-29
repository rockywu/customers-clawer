import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
const allowed = new Set(['node:timers/promises', 'node:crypto', 'node:dns/promises', 'node:https']);

export async function buildProgram(platform, operation, version, json, folder, login) {
  if (platform === 'xhs' && !['add','verify','peer'].includes(operation)) throw Error('Unsupported XHS entry');
  const entry = platform + '.' + operation;
  let contents;
  if (operation === 'add' || operation === 'verify') {
    const [open, verify] = login.platforms[platform].steps;
    contents = `import {account} from './runner/account.ts';
export default async function ${platform}_${operation}(host) {
  return account(host, ${verify.timeoutMs}, ${open.timeoutMs});
}`;
  } else {
    const rules = { flow: json(folder + '/flows/' + operation + '.json'),
      selectors: json(platform === 'xhs' ? directory + 'entries/xhs/platform.json' : folder + '/platforms/' + platform + '.json')[operation] };
    const chain = platform + operation[0].toUpperCase() + operation.slice(1);
    const sender = operation === 'live' || platform === 'xhs' ? '' : platform === 'douyin' ? 'deliverDouyin' : 'deliver';
    const senderImport = sender
      ? `import {${sender}} from './runner/${platform === 'douyin' ? 'douyin-' : ''}delivery.ts';\n` : '';
    const modulePath = platform === 'xhs' ? './runner/xhs-peer.ts' : `./plugins/${platform}-crawler/src/${platform}.ts`;
    contents = `import {collect} from './runner/collection.ts';
import {${chain}} from '${modulePath}';
${senderImport}export default async function ${platform}_${operation}(host) {
  return collect(host,${chain},${JSON.stringify({ op:'start', scriptVersion:version, scripts:rules })}${sender ? ',' + sender : ''});
}`;
  }
  const result = await build({
    absWorkingDir: directory,
    // The release number makes unchanged code in two releases distinguishable by digest.
    banner: version > 2 ? { js: '// Customers Clawer v' + version + ' ' + entry } : undefined,
    stdin: { contents, loader: 'ts', resolveDir: directory, sourcefile: entry + '.ts' },
    bundle: true, platform: 'node', target: 'node22', format: 'esm', write: false, metafile: true,
    alias: { 'douyin-crawler': './plugins/douyin-crawler/src/index.ts',
      'playwright-tools/runtime': './plugins/playwright-tools/src/runtime.ts' },
  });
  const code = result.outputFiles[0].text;
  const output = Object.values(result.metafile.outputs)[0];
  if (output.imports.some((i) => !allowed.has(i.path) || i.kind !== 'import-statement') ||
      /\b(?:eval|require|import)\s*\(|\bprocess\./.test(code)) throw Error('Unsupported dependencies in ' + entry);
  return { code, modules: Object.keys(output.inputs).filter((p) => output.inputs[p].bytesInOutput > 0) };
}

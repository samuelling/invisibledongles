// Copies Acoustic's guitar engine (samuelling/acoustic: src/space.js + src/modal.js) into the acoustic dongle,
// without Acoustic's own processor registration.   node tools/make_acoustic.cjs /path/to/acoustic
const fs = require('fs'), path = require('path');
const src = path.resolve(process.argv[2] || '../acoustic');
const space = fs.readFileSync(path.join(src, 'src/space.js'), 'utf8');
const modal = fs.readFileSync(path.join(src, 'src/modal.js'), 'utf8');
const cut = modal.search(/if \(typeof registerProcessor/);
if (cut < 0) throw new Error('registration block not found in modal.js');
const out = '// Acoustic\'s guitar engine (samuelling/acoustic: src/space.js, src/modal.js), copied by tools/make_acoustic.cjs.\n' +
  '// Unchanged except that Acoustic\'s own processor registration is left out. Rebuild when Acoustic changes.\n' +
  space + '\n' + modal.slice(0, cut) + '\n})(typeof globalThis !== \'undefined\' ? globalThis : this);\n';
fs.writeFileSync(path.join(__dirname, '../dongles/acoustic/acoustic-dsp.js'), out);
console.log('wrote dongles/acoustic/acoustic-dsp.js', out.length, 'bytes');

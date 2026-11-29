import { generate, unwrap } from './studykit.js';
import assert from 'node:assert';

const bio = `Turn these biology lecture notes into 12 multiple-choice questions, 4 theory questions and 10 flashcards. Include answers and explanations.

Cell Structure
- Mitochondria: organelles that produce ATP through cellular respiration.
- The nucleus is the organelle that contains the cell's DNA and controls gene expression.
- Ribosomes are small structures that build proteins from amino acids.
- Eukaryotic cells have a nucleus, while prokaryotic cells do not, because their DNA floats freely in the cytoplasm.

Cell Membrane
The cell membrane is a selectively permeable barrier made of a phospholipid bilayer. Diffusion is the movement of particles from an area of high concentration to an area of low concentration. Osmosis is the diffusion of water across a selectively permeable membrane. Active transport requires energy in the form of ATP, so it can move substances against a concentration gradient. A typical animal cell membrane is about 7 nanometres thick.

Cellular Respiration
Glycolysis is the first stage of respiration and takes place in the cytoplasm, producing 2 ATP per glucose molecule. The Krebs cycle takes place in the mitochondria and produces carbon dioxide. The electron transport chain produces about 34 ATP, which is why aerobic respiration is far more efficient than anaerobic respiration.`;

const out = generate(bio);
for (const s of ['STUDY PACK', '[1] TOPIC SUMMARIES', '[2] KEY DEFINITIONS', '[3] MULTIPLE-CHOICE', '[4] THEORY', '[5] FLASHCARDS', '[6] ANSWER KEY']) assert(out.includes(s), 'missing ' + s);
assert(out.includes('Subject: Biology'), 'subject');
assert(out.includes('Cell Structure') && out.includes('Cellular Respiration'), 'headings');
assert(/Mitochondria: organelles/.test(out), 'delimited def');
assert(/Osmosis: the diffusion of water/.test(out), 'copular def');
assert((out.match(/^Q\d+\./gm) || []).length >= 8, 'mcq count');
assert((out.match(/^Card \d+/gm) || []).length === 10, 'card count');
assert((out.match(/^T\d+\. /gm) || []).length === 4, 'theory count');
assert(generate(bio) === out, 'deterministic');
assert(/^[\x09\x0A\x0D\x20-\x7E]*$/.test(out), 'ascii only');
assert(generate(JSON.stringify({ text: bio })) === out, 'wrapped');
assert(generate({ requirement: { text: bio } }) === out, 'nested');
assert(generate('hello').includes('input needed'), 'help');
// every MCQ answer appears among its options
for (const m of out.matchAll(/^Q(\d+): ([A-D])\) (.+)$/gm)) {
  const block = out.split(`Q${m[1]}. `)[1].split('\n\n')[0];
  assert(block.includes(`${m[2]}) ${m[3]}`), 'answer mismatch Q' + m[1]);
}
console.log(out);
console.log('\n\nALL TESTS PASSED');

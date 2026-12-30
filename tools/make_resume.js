// Builds a one-page resume .docx from a tailored JSON file.
// Usage: node make_resume.js <content.json> <out.docx>
const fs = require('fs');
const {
  Document, Packer, Paragraph, TextRun, ExternalHyperlink, AlignmentType,
  TabStopType, BorderStyle, LevelFormat, Tab,
} = require('docx');

const [, , contentPath, outPath] = process.argv;
const C = JSON.parse(fs.readFileSync(contentPath, 'utf8'));

const FONT = 'Times New Roman';
const BODY = 21; // 10.5pt in half-points
const MARGIN_X = 576; // 0.4in
const PAGE_W = 12240;
const RIGHT = PAGE_W - 2 * MARGIN_X;
const SKILL_TAB = 1750;

const run = (text, o = {}) => new TextRun({ text, font: FONT, size: BODY, ...o });
// A run that starts with a real tab element (literal \t is not reliably honored).
const tabRun = (text, o = {}) => new TextRun({ children: [new Tab(), text], font: FONT, size: BODY, ...o });
const link = (text, url, o = {}) => new ExternalHyperlink({
  link: url,
  children: [run(text, { color: '1155CC', underline: {}, ...o })],
});
const tight = { before: 0, after: 0, line: 240 };

const heading = (text) => new Paragraph({
    style: 'Body',
  alignment: AlignmentType.CENTER,
  spacing: { before: 160, after: 70 },
  border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } },
  children: [run(text, { bold: true, size: 24 })],
});

const twoSide = (left, right, o = {}) => new Paragraph({
    style: 'Body',
  spacing: tight,
  tabStops: [{ type: TabStopType.RIGHT, position: RIGHT }],
  children: [...left, tabRun(right, o)],
});

const bullet = (text) => new Paragraph({
    style: 'Body',
  numbering: { reference: 'dots', level: 0 },
  alignment: AlignmentType.BOTH,
  spacing: { before: 30, after: 30, line: 240 },
  children: [run(text)],
});

const entry = (e, first) => [
  new Paragraph({
    style: 'Body',
    spacing: { before: first ? 0 : 110, after: 0, line: 240 },
    tabStops: [{ type: TabStopType.RIGHT, position: RIGHT }],
    children: [run(e.org, { bold: true }), tabRun(e.location, { bold: true })],
  }),
  twoSide([run(e.title, { italics: true })], e.dates, { italics: true }),
  ...e.bullets.map(bullet),
];

const project = (p, first) => [
  new Paragraph({
    style: 'Body',
    spacing: { before: first ? 0 : 110, after: 0, line: 240 },
    children: [
      p.url ? link(p.name, p.url, { bold: true }) : run(p.name, { bold: true }),
      run(' | ', { bold: true }),
      run(p.tech, { bold: true, italics: true }),
    ],
  }),
  ...p.bullets.map(bullet),
];

const contact = [];
C.contact.forEach((c, i) => {
  if (i) contact.push(run(' | '));
  contact.push(c.url ? link(c.text, c.url) : run(c.text));
});

// Optional `summary` (one line under the contact row) and `section_order`
// (default: education first, for new-grad roles).
const SECTIONS = {
  education: () => [heading('EDUCATION'), ...C.education.flatMap((e, i) => entry(e, i === 0))],
  experience: () => [heading('WORK EXPERIENCE'), ...C.experience.flatMap((e, i) => entry(e, i === 0))],
  projects: () => [heading('PROJECTS'), ...C.projects.flatMap((p, i) => project(p, i === 0))],
  skills: () => [heading('TECHNICAL SKILLS'), ...C.skills.map(([label, value]) => new Paragraph({
    style: 'Body',
    spacing: tight,
    tabStops: [{ type: TabStopType.LEFT, position: SKILL_TAB }],
    indent: { left: SKILL_TAB, hanging: SKILL_TAB },
    children: [run(label, { bold: true }), tabRun(value)],
  }))],
};
const order = C.section_order || ['education', 'experience', 'projects', 'skills'];

const children = [
  new Paragraph({
    style: 'Body', alignment: AlignmentType.CENTER, spacing: tight, children: [run(C.name, { bold: true, size: 28 })] }),
  new Paragraph({
    style: 'Body', alignment: AlignmentType.CENTER, spacing: tight, children: contact }),
  ...(C.summary ? [new Paragraph({
    style: 'Body', alignment: AlignmentType.CENTER, spacing: { before: 80, after: 0, line: 240 },
    children: [run(C.summary, { italics: true })] })] : []),
  ...order.flatMap((name) => SECTIONS[name]()),
];

const doc = new Document({
  creator: C.name,
  title: `${C.name} Resume`,
  styles: {
    default: { document: { run: { font: FONT, size: BODY } } },
    paragraphStyles: [{ id: 'Body', name: 'Body', basedOn: 'Normal', run: { font: FONT, size: BODY }, paragraph: { spacing: tight } }],
  },
  numbering: {
    config: [{
      reference: 'dots',
      levels: [{
        level: 0, format: LevelFormat.BULLET, text: '●', alignment: AlignmentType.LEFT,
        style: {
          run: { font: 'Arial', size: 16 },
          paragraph: { indent: { left: 640, hanging: 340 } },
        },
      }],
    }],
  },
  sections: [{
    properties: {
      page: {
        size: { width: PAGE_W, height: 15840 },
        margin: { top: 432, bottom: 432, left: MARGIN_X, right: MARGIN_X },
      },
    },
    children,
  }],
});

Packer.toBuffer(doc).then((buf) => fs.writeFileSync(outPath, buf));

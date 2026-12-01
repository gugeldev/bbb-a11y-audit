const { chromium } = require(process.cwd() + '/node_modules/playwright');
const fs = require('fs');
const path = require('path');
const run = process.argv[2],
  out = process.argv[3];
const f = JSON.parse(fs.readFileSync(path.join(run, 'findings.json')));
fs.mkdirSync(out, { recursive: true });
(async () => {
  const b = await chromium.launch();
  const made = [];
  for (const x of f.findings.filter((x) => x.bucket === 'now')) {
    (x.evidenceShots || []).forEach((s, i) => made.push([x, s, i]));
  }
  for (const [x, s, i] of made) {
    const file = path.join(run, 'raw/runtime/shots', s.shot.replace('/', '--') + '.jpg');
    const img = 'data:image/jpeg;base64,' + fs.readFileSync(file).toString('base64');
    const { width, height } = s.viewport;
    const boxes = (s.boxes || [])
      .map(
        (bx, n) =>
          `<div style="position:absolute;left:${bx.x - 3}px;top:${bx.y - 3}px;width:${bx.w + 6}px;height:${bx.h + 6}px;border:3px solid #E11D48;border-radius:4px"></div><div style="position:absolute;left:${Math.max(0, bx.x - 3)}px;top:${Math.max(0, bx.y - 27)}px;background:#E11D48;color:#fff;font:700 15px system-ui;padding:2px 7px;border-radius:4px">${n + 1}</div>`,
      )
      .join('');
    const p = await b.newPage({ viewport: { width, height } });
    await p.setContent(
      `<body style="margin:0"><div style="position:relative;width:${width}px;height:${height}px"><img src="${img}" style="width:${width}px;height:${height}px;display:block">${boxes}</div></body>`,
    );
    await p.screenshot({ path: path.join(out, `${x.id}-${i + 1}.jpg`), type: 'jpeg', quality: 82 });
    await p.close();
  }
  await b.close();
  console.log('images', made.length);
})();

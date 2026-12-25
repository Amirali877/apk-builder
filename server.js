const express = require('express');
const multer = require('multer');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 3000;

const TEMPLATE = path.join(__dirname, 'template', 'android-webview');
const BUILDS = '/tmp/builds';
const RESULTS = '/tmp/results';
const UPLOADS = '/tmp/uploads';
for (const d of [BUILDS, RESULTS, UPLOADS]) fs.mkdirSync(d, { recursive: true });

const upload = multer({ dest: UPLOADS, limits: { fileSize: 60 * 1024 * 1024 } });
app.use(express.static('public'));

const jobs = new Map();

app.post('/api/build',
  upload.fields([{ name: 'htmlZip', maxCount: 1 }, { name: 'icon', maxCount: 1 }]),
  async (req, res) => {
    try {
      const { appName, packageName, versionName, versionCode, orientation, backgroundColor } = req.body;

      if (!req.files?.htmlZip) return res.status(400).json({ error: 'فایل ZIP الزامی است' });
      if (!appName || !packageName || !versionName || !versionCode)
        return res.status(400).json({ error: 'همه فیلدهای الزامی را پر کن' });
      if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(packageName))
        return res.status(400).json({ error: 'نام پکیج نامعتبر (مثال: com.example.app)' });
      if (!/^\d+$/.test(String(versionCode)))
        return res.status(400).json({ error: 'کد نسخه باید عدد باشد' });

      const jobId = crypto.randomUUID();
      jobs.set(jobId, { status: 'queued' });
      res.json({ jobId });

      processBuild(jobId, req.files, {
        appName, packageName, versionName,
        versionCode: parseInt(versionCode, 10),
        orientation: orientation || 'auto',
        backgroundColor: backgroundColor || '#7c3aed'
      }).catch(err => {
        console.error('[FAIL]', jobId, err);
        jobs.set(jobId, { status: 'failed', error: err.message });
      });
    } catch (err) { res.status(500).json({ error: err.message }); }
  }
);

app.get('/api/status/:jobId', (req, res) => {
  const j = jobs.get(req.params.jobId);
  if (!j) return res.status(404).json({ error: 'not found' });
  res.json(j);
});

app.get('/api/download/:jobId', (req, res) => {
  const j = jobs.get(req.params.jobId);
  if (!j || j.status !== 'done') return res.status(404).json({ error: 'not ready' });
  res.download(j.apkPath, j.apkFilename);
});

async function processBuild(jobId, files, opts) {
  jobs.set(jobId, { status: 'building' });
  const work = path.join(BUILDS, jobId);
  await fsp.cp(TEMPLATE, work, { recursive: true });

  const www = path.join(work, 'app/src/main/assets/www');
  await fsp.mkdir(www, { recursive: true });

  const zip = new AdmZip(files.htmlZip[0].path);
  let hasIndex = false;
  for (const e of zip.getEntries()) {
    if (e.entryName.includes('..') || e.entryName.startsWith('/'))
      throw new Error('مسیر نامعتبر در ZIP');
    if (e.entryName === 'index.html') hasIndex = true;
  }
  if (!hasIndex) throw new Error('index.html در ریشه ZIP نیست');
  zip.extractAllTo(www, true);

  await updateIcons(work, files.icon?.[0]?.path, opts.backgroundColor);
  await personalize(work, opts);

  await execFileAsync('gradle', ['assembleDebug', '--no-daemon'], {
    cwd: work, maxBuffer: 1024 * 1024 * 100, timeout: 15 * 60 * 1000
  });

  const apkSrc = path.join(work, 'app/build/outputs/apk/debug/app-debug.apk');
  const apkPath = path.join(RESULTS, jobId + '.apk');
  await fsp.copyFile(apkSrc, apkPath);

  jobs.set(jobId, {
    status: 'done',
    apkPath,
    apkFilename: opts.packageName + '-' + opts.versionName + '.apk'
  });
}

async function updateIcons(work, iconPath, bg) {
  const sizes = { 'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96,
                  'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192 };
  for (const [folder, size] of Object.entries(sizes)) {
    const dir = path.join(work, 'app/src/main/res', folder);
    await fsp.mkdir(dir, { recursive: true });
    const out = path.join(dir, 'ic_launcher.png');
    if (iconPath) {
      await execFileAsync('convert', [iconPath,
        '-resize', size + 'x' + size + '^',
        '-gravity', 'center', '-extent', size + 'x' + size, out]);
    } else {
      await execFileAsync('convert', ['-size', size + 'x' + size, 'xc:' + bg, out]);
    }
  }
}

async function personalize(work, opts) {
  const r = {
    '{{APP_ID}}': opts.packageName,
    '{{VERSION_CODE}}': String(opts.versionCode),
    '{{VERSION_NAME}}': opts.versionName,
    '{{APP_NAME}}': escapeXml(opts.appName),
    '{{ORIENTATION_ATTR}}':
      opts.orientation === 'portrait' ? 'android:screenOrientation="portrait"' :
      opts.orientation === 'landscape' ? 'android:screenOrientation="landscape"' : ''
  };
  for (const f of ['app/build.gradle', 'app/src/main/AndroidManifest.xml',
                   'app/src/main/res/values/strings.xml']) {
    const p = path.join(work, f);
    let c = await fsp.readFile(p, 'utf8');
    for (const [k, v] of Object.entries(r)) c = c.split(k).join(v);
    await fsp.writeFile(p, c);
  }
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, c =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

setInterval(async () => {
  const cutoff = Date.now() - 3600000;
  for (const d of [BUILDS, RESULTS, UPLOADS]) {
    try {
      for (const e of await fsp.readdir(d)) {
        const p = path.join(d, e);
        const s = await fsp.stat(p);
        if (s.mtimeMs < cutoff) await fsp.rm(p, { recursive: true, force: true });
      }
    } catch {}
  }
}, 30 * 60 * 1000);

app.listen(PORT, () => console.log('http://localhost:' + PORT));
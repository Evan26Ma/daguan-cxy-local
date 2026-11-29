import fs from 'node:fs/promises';
import path from 'node:path';

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export function createExamImageLoader({ dataDir, bundledDataDir, bankRoot }) {
  return async function loadImage(reference, { session } = {}) {
    const text = String(reference || '');
    if (text.length > 2000 || text.includes('\\') || /(?:^|\/)\.\.(?:\/|$)/.test(text)) throw new Error('题图引用格式无效');
    let pathname;
    try { pathname = decodeURIComponent(new URL(text, 'https://daguan.invalid/').pathname); }
    catch { throw new Error('题图引用格式无效'); }
    const match = /\/(?:assets|question-assets)\/([0-9a-f]{64})(?:\.(png|jpe?g|webp|gif))?$/i.exec(pathname);
    if (!match) throw new Error('本题图片没有可验证的本地资源，需复核原题');
    const ext = (match[2] || 'png').toLowerCase();
    const filename = `${match[1].toLowerCase()}.${ext}`;
    const names = [filename];
    if (ext === 'jpg') names.push(filename.replace(/\.jpg$/, '.jpeg'));
    if (ext === 'jpeg') names.push(filename.replace(/\.jpeg$/, '.jpg'));
    const roots = [bundledDataDir];
    const pinned = bankRoot(session?.bankId || 'bundled');
    if (pinned) roots.unshift(pinned);
    const versionsDir = path.join(dataDir, 'question-bank', 'versions');
    const versions = await fs.readdir(versionsDir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    for (const id of versions.filter(name => /^[0-9a-f-]{36}$/.test(name))) roots.push(path.join(versionsDir, id));
    for (const root of [...new Set(roots)]) {
      for (const name of names) {
        const file = path.join(root, 'assets', name);
        let stat;
        try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        if (stat.size > 8 * 1024 * 1024) throw new Error('题图过大，需压缩后批改');
        const buffer = await fs.readFile(file);
        return `data:${MIME[ext]};base64,${buffer.toString('base64')}`;
      }
    }
    throw new Error('题图尚未下载，无法完成识图批改');
  };
}

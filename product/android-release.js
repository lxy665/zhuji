const downloads = Array.from(document.querySelectorAll('[data-android]'));
const notices = Array.from(document.querySelectorAll('[data-release-info]'));
const source = 'https://github.com/lxy665/zhuji/releases/latest';
let pendingRelease;
function displayRelease(row) {
  const ok = row && !row.reuse && /^\d+\.\d+\.\d+$/.test(row.version) &&
    /^[a-f0-9]{64}$/.test(row.sha256) && Number.isSafeInteger(row.size) && row.size > 0;
  for (const link of downloads) {
    link.href = ok ? '/api/app/releases/' + row.sha256 + '.apk' : source;
    if (ok) link.download = 'zhuji-v' + row.version + '.apk';
    else link.removeAttribute('download');
    if (link.dataset.android === 'version') link.textContent = ok ? '下载铸己 v' + row.version + ' ↓' : '前往 GitHub 下载 ↗';
    link.title = ok ? '铸己 Android v' + row.version : '在 GitHub 查看正式版本';
  }
  for (const label of notices) {
    label.textContent = ok ? 'v' + row.version + ' · ' + (row.size / 1048576).toFixed(1) + ' MB · Android 正式版'
      : '可在 GitHub Releases 下载 Android 正式版';
  }
  const notes = document.querySelector('[data-release-notes]');
  if (notes) {
    notes.hidden = !ok || !row.notes;
    notes.textContent = ok && row.notes ? '本次更新：' + row.notes : '';
  }
}
function refreshRelease() {
  if (pendingRelease) return pendingRelease;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 6000);
  pendingRelease = fetch('/api/app/releases/website', {cache:'no-store',signal:abort.signal})
    .then(res => { if (!res.ok) throw Error(); return res.json(); })
    .then(({data}) => displayRelease(data.latest))
    .catch(() => displayRelease(null))
    .finally(() => { clearTimeout(timeout); pendingRelease = undefined; });
  return pendingRelease;
}
refreshRelease();
window.addEventListener('pageshow', e => { if (e.persisted) refreshRelease(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshRelease(); });
setInterval(() => { if (!document.hidden) refreshRelease(); }, 60000);
for (const link of downloads) link.addEventListener('click', async e => {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  await refreshRelease();
  window.location.assign(link.href);
});

const downloads = Array.from(document.querySelectorAll('[data-android]'));
const notices = Array.from(document.querySelectorAll('[data-release-info]'));
const original = new Map(downloads.map(link => [link, link.textContent]));
let pendingRelease;
function displayRelease(row, unavailable = false) {
  const ok = row && !row.reuse && /^\d+\.\d+\.\d+$/.test(row.version) &&
    /^[a-f0-9]{64}$/.test(row.sha256) && Number.isSafeInteger(row.size) && row.size > 0;
  for (const link of downloads) {
    if (ok) {
      link.href = '/api/app/releases/' + row.sha256 + '.apk';
      link.download = 'zhuji-v' + row.version + '.apk';
      link.removeAttribute('aria-disabled');
      if (link.dataset.android === 'version') link.textContent = '下载铸己 v' + row.version + ' ↓';
      else if (link.textContent !== original.get(link)) link.textContent = original.get(link);
      link.title = '铸己 Android v' + row.version;
    } else {
      link.removeAttribute('href');
      link.removeAttribute('download');
      link.setAttribute('aria-disabled', 'true');
      link.textContent = unavailable ? '暂时无法获取版本' : '暂无可下载版本';
      link.title = '稍后再试';
    }
  }
  for (const label of notices) {
    label.textContent = ok ? 'v' + row.version + ' · ' + (row.size / 1048576).toFixed(1) + ' MB · Android 正式版'
      : unavailable ? '获取版本失败，请稍后刷新。' : '暂未发布 Android 正式版';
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
    .catch(() => displayRelease(null, true))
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
  if (link.hasAttribute('href')) window.location.assign(link.href);
});

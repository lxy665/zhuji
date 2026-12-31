import { useEffect, useRef, useState, type FormEvent } from 'react';
import { type AdminSession, errorText } from './api';
import { GlassButton, LiquidGlass } from './LiquidGlass';
import { GlassSelect } from './GlassSelect';
import { cardMaterial } from './liquid-card';
import { chinaDateTime, useData } from './useData';

type Release = { withdrawn?:string; history?:Release[]; version:string; notes:string; size:number; published:string; sha256:string; reuse?:string };
const mb = (bytes:number) => (bytes/1048576).toFixed(1)+' MB';
const chunkSize = 512*1024;

async function encode(blob:Blob) {
  return new Promise<string>((resolve,reject)=>{
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

type Decision = { version:string; withdraw?:boolean; restore?:Release; notes?:string; confirm:()=>Promise<void> };

export function Releases({session,open,report}:{session:AdminSession;open:boolean;report:(label:string)=>void}) {
  const [decision, ask] = useState<Decision>();
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layout = grid.current;
    const editor = layout?.querySelector<HTMLElement>('.release-panel');
    if (!open || !layout || !editor) return;
    const sidebar = document.querySelector<HTMLElement>('.workspace .sidebar');
    const measure = () => {
      const desktop = sidebar && getComputedStyle(sidebar).position === 'sticky';
      const height = desktop ? sidebar.getBoundingClientRect().bottom - layout.getBoundingClientRect().top - window.scrollY : 0;
      layout.style.setProperty('--editor-height', height > 360 ? height + 'px' : 'max(510px, 68dvh)');
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (sidebar) observer.observe(sidebar);
    observer.observe(layout.previousElementSibling!);
    window.addEventListener('resize',measure);
    return () => { observer.disconnect(); window.removeEventListener('resize',measure); };
  }, [open]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState('');
  useEffect(() => {
    if (decision && open) dialog.current?.showModal();
    else { dialog.current?.close(); if (!open) ask(undefined); }
  }, [decision,open]);
  const [refresh, reload] = useState(0);
  const {data,error} = useData<{items:Release[]}>(session,open?'/admin/releases':null,refresh);
  const [reuse,choose] = useState('');
  const [file,setFile] = useState<File>();
  const [progress,update] = useState<number>();
  const [message,notice] = useState('');
  const [failure,fail] = useState('');
  const rows = data?.items ?? [];
  const available = rows.filter(r=>!r.withdrawn);
  const current = available[0];
  const eligible = (v:string) => !current || v.localeCompare(current.version,'en',{numeric:true})>0;
  const source = available.find(r=>r.version===reuse);
  const busy = progress !== undefined;
  useEffect(() => {
    report(busy ? '发布 v'+target+' · '+progress+'%' : !open && target ? (failure?'发布失败':'已发布 v'+target) : '');
    if(open && !busy && target) setTarget('');
    return () => report('');
  },[busy,progress,report,open,target,failure]);
  useEffect(() => {
    if (!busy) return;
    const warn = (event:BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload',warn);
    return () => window.removeEventListener('beforeunload',warn);
  },[busy]);
  const [changing, setChanging] = useState(false);
  async function change(row:Release, restore=false) {
    fail(''); notice(''); setChanging(true);
    const {version,published,notes,size,withdrawn} = row;
    try {
      if (restore) await session.post('/admin/releases/publish',{version,notes,size,restore:withdrawn,reuse:version});
      else await session.post('/admin/releases/withdraw',{version,published});
      choose(''); reload(n=>n+1); notice('v'+version+(restore?' 已重新发布':' 已撤回'));
    } catch(e) { fail(errorText(e)); } finally { setChanging(false); }
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy || changing) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const version = String(fields.get('version')).trim();
    const notes = String(fields.get('notes')).trim();
    fail('');notice('');
    if(!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version)||!notes) return fail('请填写三段式版本号和更新说明');
    if(!eligible(version)) return fail('请输入高于当前最新版本的版本号');
    if(!source && (!file || !file.name.toLowerCase().endsWith('.apk') || !file.size || file.size>268435456)) return fail('请选择 256 MB 以内的 APK 文件');
    const restore=rows.find(r=>r.version===version && r.withdrawn);
    ask({version,notes,restore,confirm:async () => {
    setTarget(version); update(0);
    try {
      let upload:string|undefined;
      if(!source && file) {
        upload=crypto.randomUUID();
        for(let offset=0;offset<file.size;offset+=chunkSize){
          const content=await encode(file.slice(offset,offset+chunkSize));
          const {received}=await session.post<{received:number}>('/admin/releases/chunk',{upload,offset,content});
          update(Math.floor(received*100/file.size));
        }
      }
      await session.post('/admin/releases/publish',{version,notes,size:source?.size??file?.size,upload,restore:restore?.withdrawn,reuse:reuse||undefined});
      form.reset(); setFile(undefined); choose(''); reload(n=>n+1); notice('v'+version+' 已发布，用户下次检查更新时可见。');
    } catch(e) { fail(errorText(e)); } finally { update(undefined); }
    }});
  }
  return <div className="release-page" hidden={!open}>
    <dialog className="release-dialog" ref={dialog} aria-labelledby="release-title"
      onCancel={()=>ask(undefined)} onClick={e=>{if(e.target===e.currentTarget)ask(undefined)}}>
      {decision && <section>
        <span className="release-kicker">铸己 · Android</span>
        <h2 id="release-title">{decision.withdraw?'撤回更新':decision.restore?'重新发布':'发布新版本'} v{decision.version}</h2>
        {decision.withdraw ? <p>停止推送，官网将显示上一个可用正式版。已安装的用户不会降级，发布历史和安装包会保留。</p> : <>
          <div className="release-summary">
            <strong>{decision.restore && !decision.notes?'沿用原安装包':source?'复用 v'+source.version:file?.name} · {mb((!decision.notes && decision.restore?.size)||source?.size||file?.size||0)}</strong>
            <p>{decision.notes??decision.restore?.notes}</p>
          </div>
          <p>{(decision.notes?source:decision.restore?.reuse)?'复用不会改变安装后的版本号。':''}发布后，使用旧版的用户将在检查更新时收到提示。</p>
        </>}
        <footer>
          <GlassButton type="button" className="secondary" onClick={()=>ask(undefined)}>取消</GlassButton>
          <GlassButton type="button" onClick={()=>{ask(undefined);void decision.confirm()}}>{decision.withdraw?'确认撤回':'确认发布'}</GlassButton>
        </footer>
      </section>}
    </dialog>
    <h1>版本发布</h1>
    <div className="release-grid" ref={grid}>
      <LiquidGlass as="section" {...cardMaterial} className="product-card release-panel">
        <h2>发布 Android 更新</h2>
        <form onSubmit={submit}>
          <label>版本号<input name="version" placeholder="例如 3.3.14" required disabled={busy}/></label>
          <label>安装包<GlassSelect value={reuse} onValueChange={v=>{if(!busy) choose(v)}}>
            <option value="">上传新 APK</option>{available.map(r=><option key={r.version} value={r.version}>复用 v{r.version} · {mb(r.size)}</option>)}
          </GlassSelect></label>
          {source?<p>复用现有文件不会改变安装后的版本号。仅建议用于验证更新流程。</p>:
            <label className="apk-file">{file?file.name+' · '+mb(file.size):'选择正式签名的 APK · 最大 256 MB'}
              <input aria-label="选择 APK" type="file" accept=".apk" disabled={busy} onChange={e=>setFile(e.target.files?.[0])}/>
            </label>}
          <label className="release-notes">更新说明<textarea name="notes" disabled={busy} rows={5} required maxLength={1200} placeholder="用户将在更新弹窗中看到这些内容"/></label>
          {busy && <><progress max={100} value={progress}/><small>可以切换其他菜单。请保留此标签页并保持登录。</small></>}
          <GlassButton type="submit" disabled={busy || changing || !data}>{busy?'正在发布 '+progress+'%':'确认发布'}</GlassButton>
          {message && <p role="status">{message}</p>}
          {(failure||error) && <p role="alert" className="error">{failure||error}</p>}
        </form>
      </LiquidGlass>
      <LiquidGlass as="section" {...cardMaterial} className="product-card release-panel release-history">
        <h2 id="release-history-heading">发布历史</h2>
        <div className="product-card__body release-history-list" role="region" aria-labelledby="release-history-heading" tabIndex={0}>
        {data && !rows.length && <p>暂无发布记录。首次发布后，版本号会出现在统计筛选中。</p>}
        {rows.map(r=><article key={r.version}>
          <h3>v{r.version} {r.withdrawn ? <small className="withdrawn">已撤回</small> : r===current && <small>当前推送</small>}</h3>
          <span>{chinaDateTime(r.published)} · {mb(r.size)} {r.reuse && ' · 复用 v'+r.reuse}</span>
          <p>{r.notes}</p>
          {r.withdrawn && <p>撤回于 {chinaDateTime(r.withdrawn)}</p>}
          {!!r.history?.length && <details><summary>过往撤回记录 · {r.history.length}</summary>
            {[...r.history].reverse().map(h=><div key={h.published}>
              <span>{chinaDateTime(h.published)} 发布 · {chinaDateTime(h.withdrawn!)} 撤回</span>
              <p>{h.notes}</p>
            </div>)}
          </details>}
          <div className="release-actions">
            {!r.withdrawn && <a href={'/api/app/releases/'+r.sha256+'.apk'}>下载 APK ↓</a>}
            {r===current && <GlassButton disabled={busy||changing} type="button" className="secondary" onClick={()=>ask({version:r.version,withdraw:true,confirm:()=>change(r)})}>撤回版本</GlassButton>}
            {r.withdrawn && eligible(r.version) && <>
              <GlassButton disabled={busy||changing} type="button" onClick={()=>ask({version:r.version,restore:r,confirm:()=>change(r,true)})}>重新发布</GlassButton>
              <span>沿用原包和说明。换包请在发布表单填写同一版本号。</span>
            </>}
            {r.withdrawn && !eligible(r.version) && <span>当前推送版本更高，无法重新发布旧版。</span>}
          </div>
        </article>)}
        </div>
      </LiquidGlass>
    </div>
  </div>;
}
